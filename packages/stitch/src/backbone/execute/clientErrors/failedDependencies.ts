import {
  getNamedType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  type GraphQLOutputType,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getStitchingInfo } from '../../../getStitchingInfo.js';
import { RESOLVE_TO_RSS_ALIAS_PREFIX } from '../../plan/resolveTo/config.js';
import { stitchKeyFieldNameFromAlias } from '../../stitchKeyAlias.js';
import type { BackboneExecutionContext, PathSegment } from '../../types.js';
import { matchEntityParent } from '../batchFetchNode.js';
import { fragmentApplies } from '../leafKeys.js';
import { readRuntimeTypename } from '../runtimeTypename.js';
import type { ClientObject } from './selection.js';

/** Fields that one plan node adds to an object. */
type FieldSource = {
  /** Response key -> schema field name. */
  fields: Map<string, string>;
  /** Whether the node needs the field at `path` before it can load `fieldName`. */
  needs: (path: readonly string[], fieldName: string) => boolean;
  /**
   * Set for an entity fetch: whether the failure of the response path makes the
   * whole row null. The row can hold fields of other selections of the request.
   */
  emptiesRow?: (path: readonly string[]) => boolean;
};

const RSS_ALIAS = new RegExp(`^${RESOLVE_TO_RSS_ALIAS_PREFIX}(.+?)(?:_\\d+)?$`);

function selects(selectionSet: SelectionSetNode, path: readonly string[]): boolean {
  return selectionSet.selections.some(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return selects(selection.selectionSet, path);
    }
    if (selection.kind !== Kind.FIELD || selection.name.value !== path[0]) {
      return false;
    }
    return (
      path.length === 1 ||
      selection.selectionSet == null ||
      selects(selection.selectionSet, path.slice(1))
    );
  });
}

/** Schema field names of a response path, or undefined if it is not selected. */
function schemaPath(
  selectionSet: SelectionSetNode | undefined,
  path: readonly string[],
): string[] | undefined {
  for (const selection of selectionSet?.selections ?? []) {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const names = schemaPath(selection.selectionSet, path);
      if (names != null) {
        return names;
      }
    } else if (
      selection.kind === Kind.FIELD &&
      (selection.alias?.value ?? selection.name.value) === path[0]
    ) {
      const nested = path.length > 1 ? schemaPath(selection.selectionSet, path.slice(1)) : [];
      if (nested != null) {
        return [selection.name.value, ...nested];
      }
    }
  }
  return undefined;
}

/** Whether every type from the entity down to the failed field is non-null. */
function isNonNullChain(
  subschema: Subschema,
  entityTypeName: string,
  path: readonly string[],
): boolean {
  let parent = subschema.transformedSchema.getType(entityTypeName);
  return path.every((name, i) => {
    if (!isObjectType(parent) && !isInterfaceType(parent)) {
      return false;
    }
    let type: GraphQLOutputType | undefined = parent.getFields()[name]?.type;
    if (!isNonNullType(type)) {
      return false;
    }
    parent = getNamedType(type);
    // The failure is below this field, so it also has to pass the list items.
    while (i < path.length - 1 && isNonNullType(type) && isListType(type.ofType)) {
      type = type.ofType.ofType as GraphQLOutputType;
    }
    return isNonNullType(type);
  });
}

function collectFieldNames(
  ctx: BackboneExecutionContext,
  selectionSet: SelectionSetNode,
  typeName: string | undefined,
  fields = new Map<string, string>(),
): Map<string, string> {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      fields.set(selection.alias?.value ?? selection.name.value, selection.name.value);
      continue;
    }
    const fragment =
      selection.kind === Kind.FRAGMENT_SPREAD ? ctx.fragments[selection.name.value] : selection;
    if (
      fragment != null &&
      fragmentApplies(ctx.schema, typeName, fragment.typeCondition?.name.value)
    ) {
      collectFieldNames(ctx, fragment.selectionSet, typeName, fields);
    }
  }
  return fields;
}

function endsAt(flattenPaths: PathSegment[][] | undefined, object: ClientObject): boolean {
  const names = object.path.filter(segment => typeof segment === 'string');
  return (flattenPaths ?? [[]]).some(flattenPath => {
    const flattenNames = flattenPath.filter(segment => typeof segment === 'string');
    return (
      flattenNames.length === names.length && flattenNames.every((name, i) => name === names[i])
    );
  });
}

function fieldSourcesOf(ctx: BackboneExecutionContext, object: ClientObject): FieldSource[] {
  const stitchingInfo = getStitchingInfo(ctx.schema);
  const typeName = readRuntimeTypename(object.value);
  const sources: FieldSource[] = [];

  const addEntity = (
    entity: {
      entityTypeName?: string;
      flattenPaths?: PathSegment[][];
      selectionSet?: SelectionSetNode;
    },
    subschema: Subschema,
    rowSelections: ReadonlyArray<SelectionSetNode | undefined>,
  ) => {
    const { entityTypeName, flattenPaths, selectionSet } = entity;
    if (
      entityTypeName == null ||
      selectionSet == null ||
      !endsAt(flattenPaths, object) ||
      !matchEntityParent(object.value, entityTypeName, ctx.schema)
    ) {
      return;
    }
    const merged = stitchingInfo?.mergedTypes[entityTypeName];
    const keys = [
      merged?.selectionSets.get(subschema),
      ...(merged?.entryPointSelectionSets?.get(subschema) ?? []),
    ];
    const required = merged?.fieldSelectionSets.get(subschema);
    sources.push({
      fields: collectFieldNames(ctx, selectionSet, typeName),
      needs: (path, fieldName) =>
        keys.some(key => key != null && selects(key, path)) ||
        (required?.[fieldName] != null && selects(required[fieldName], path)),
      emptiesRow: path =>
        rowSelections.some(selection => {
          const names = schemaPath(selection, path);
          return names != null && isNonNullChain(subschema, typeName ?? entityTypeName, names);
        }),
    });
  };

  for (const node of ctx.planNodes ?? []) {
    if (node.kind === 'Island') {
      if (!endsAt(node.flattenPaths, object)) {
        continue;
      }
      const fieldName = node.fieldNode.name.value;
      const dependencies =
        stitchingInfo?.fieldNodesByField[typeName ?? node.parentTypeName]?.[fieldName] ?? [];
      const selectionSet: SelectionSetNode = {
        kind: Kind.SELECTION_SET,
        selections: dependencies,
      };
      sources.push({
        fields: new Map([[node.fieldNode.alias?.value ?? fieldName, fieldName]]),
        needs: path => selects(selectionSet, path),
      });
    } else if (node.kind === 'BatchFetch') {
      const { resolveToBatch } = node;
      if (resolveToBatch == null) {
        const rowSelections = node.aliases.map(alias => alias.selectionSet);
        node.aliases.forEach(alias => addEntity(alias, node.subschema, rowSelections));
      } else if (node.aliases.some(alias => endsAt(alias.flattenPaths, object))) {
        sources.push({
          fields: new Map([[resolveToBatch.responseKey, resolveToBatch.responseKey]]),
          needs: path => resolveToBatch.keyField?.split('.')[0] === path[0],
        });
      }
    } else if (node.resolveToWrite == null) {
      addEntity(node, node.subschema, [node.selectionSet]);
    } else if (endsAt(node.flattenPaths, object)) {
      const { responseKey, argsFromParent } = node.resolveToWrite;
      const parentFields = Object.values(argsFromParent ?? {}).map(path => path.split('.')[0]);
      sources.push({
        fields: new Map([[responseKey, responseKey]]),
        needs: path => parentFields.includes(path[0]),
      });
    }
  }
  return sources;
}

function leavesOf({ fields }: FieldSource): string[] {
  return [...fields.keys()].filter(key => key !== '__typename');
}

/** Schema field behind a response key, which can be a name that Mesh made up. */
function schemaFieldName(
  ctx: BackboneExecutionContext,
  object: ClientObject,
  sources: readonly FieldSource[],
  responseKey: string,
): string {
  const known =
    stitchKeyFieldNameFromAlias(responseKey) ??
    sources.find(source => source.fields.has(responseKey))?.fields.get(responseKey);
  if (known != null) {
    return known;
  }
  if (!responseKey.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX)) {
    return responseKey;
  }
  const type = ctx.schema.getType(readRuntimeTypename(object.value) ?? '');
  const name = responseKey.slice(RESOLVE_TO_RSS_ALIAS_PREFIX.length);
  const isField = (isObjectType(type) || isInterfaceType(type)) && type.getFields()[name] != null;
  return isField ? name : (RSS_ALIAS.exec(responseKey)?.[1] ?? name);
}

export type FailedDependency = {
  /** Schema field that failed. */
  fieldName: string;
  /** Null response keys of the object that the failure caused. */
  affected: ReadonlySet<string>;
  /** Whether a plan node loads fields of this object on its own. */
  isEntity: boolean;
};

/**
 * Find what the failure at `path`, relative to `object`, left null on the
 * object. The failed field can be a key or a required field of another fetch,
 * and those fetches can load keys for further ones.
 */
export function findFailedDependency(
  ctx: BackboneExecutionContext,
  object: ClientObject,
  path: readonly string[],
): FailedDependency {
  const sources = fieldSourcesOf(ctx, object);
  const affected = new Set<string>();
  const fieldName = schemaFieldName(ctx, object, sources, path[0]!);
  const isNull = (responseKey: string) => object.value[responseKey] == null;
  const queue: string[][] = [[...path]];

  for (const [responseKey, ...nested] of queue) {
    const affect = (key: string) => {
      if (key !== responseKey && isNull(key) && !affected.has(key)) {
        affected.add(key);
        queue.push([key]);
      }
    };
    const failed = [schemaFieldName(ctx, object, sources, responseKey!), ...nested];
    const failedAlias = [responseKey!, ...nested];
    for (const source of sources) {
      const keys = leavesOf(source);
      if (keys.every(isNull) && source.emptiesRow?.(failedAlias)) {
        keys.forEach(affect);
        // Later fetches skip an object that lost its row, and write nothing.
        for (const later of sources) {
          const laterKeys = leavesOf(later);
          if (later.emptiesRow && !laterKeys.some(key => Object.hasOwn(object.value, key))) {
            laterKeys.forEach(affect);
          }
        }
      }
      for (const [key, name] of source.fields) {
        if (source.needs(failed, name) || source.needs(failedAlias, name)) {
          affect(key);
        }
      }
    }
  }
  return { fieldName, affected, isEntity: sources.length > 0 };
}
