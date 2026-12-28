import {
  getNamedType,
  getNullableType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  type GraphQLError,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import { readStitchedMergeKeyField, stitchKeyFieldNameFromAlias } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext } from '../types.js';

type Path = ReadonlyArray<string | number>;

type FailedField = {
  error: unknown;
  /** The parent holds no usable value under this name, even if one is there. */
  unusable: boolean;
};

/**
 * Fields that a failed request left without a value. Later fetches read them
 * to tell a failed input from one that was never there. Created on the first
 * failure, so that queries without errors only check for `undefined`.
 */
export type FailedFields = {
  byParent: Map<Record<string, any>, Map<string, FailedField>>;
  /** Fields that were fetched together with others, but with a failed input. */
  discarded: Array<{ parent: Record<string, any>; leaf: string; paths: Path[] }>;
};

export function rememberFailedFields(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  leaves: readonly string[],
  error: unknown,
): void {
  const { byParent } = (ctx.failedFields ??= { byParent: new Map(), discarded: [] });
  let fields = byParent.get(parent);
  if (fields == null) {
    fields = new Map();
    byParent.set(parent, fields);
  }
  for (const leaf of leaves) {
    const keyName = stitchKeyFieldNameFromAlias(leaf);
    const name = keyName ?? leaf;
    const known = fields.get(name);
    fields.set(name, {
      error: known == null ? error : known.error,
      unusable: keyName != null || known?.unusable === true,
    });
  }
}

export function discardField(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  leaf: string,
  paths: Path[],
): void {
  ctx.failedFields!.discarded.push({ parent, leaf, paths });
  ctx.failedFields!.byParent.get(parent)!.get(leaf)!.unusable = true;
}

function failedInput(
  parent: Record<string, any>,
  failed: ReadonlyMap<string, FailedField>,
  names: Iterable<string>,
): FailedField | undefined {
  for (const name of names) {
    const field = failed.get(name);
    if (field != null && (field.unusable || readStitchedMergeKeyField(parent, name) == null)) {
      return field;
    }
  }
  return undefined;
}

function* selectedFields(
  selectionSet: SelectionSetNode,
): Generator<{ responseKey: string; fieldName: string }> {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const fieldName = selection.name.value;
      yield { responseKey: selection.alias?.value ?? fieldName, fieldName };
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      yield* selectedFields(selection.selectionSet);
    }
  }
}

/**
 * The error behind each requested field whose input failed: the merge key fails
 * all of them, a field that only one of them needs (`@requires`) fails that one.
 */
export function failedInputsOf(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  subschema: Subschema,
  entityTypeName: string,
  selectionSet: SelectionSetNode,
  leaves: readonly string[],
  mergeKeyNames: readonly string[] | undefined,
): Map<string, unknown> | undefined {
  const failed = ctx.failedFields?.byParent.get(parent);
  if (failed == null) {
    return undefined;
  }
  const errors = new Map<string, unknown>();
  const failedKey = mergeKeyNames && failedInput(parent, failed, mergeKeyNames);
  if (failedKey != null) {
    for (const leaf of leaves) {
      errors.set(leaf, failedKey.error);
    }
    return errors;
  }
  const required = getStitchingInfo(ctx.schema)?.mergedTypes[
    entityTypeName
  ]?.fieldSelectionSets.get(subschema);
  if (required == null) {
    return undefined;
  }
  for (const { responseKey, fieldName } of selectedFields(selectionSet)) {
    const needs = required[fieldName];
    if (needs == null || !leaves.includes(responseKey)) {
      continue;
    }
    const names = Array.from(selectedFields(needs), field => field.fieldName);
    const input = failedInput(parent, failed, names);
    if (input != null) {
      errors.set(responseKey, input.error);
    }
  }
  return errors.size ? errors : undefined;
}

/**
 * Follow a response path through the client operation. Returns `undefined` when
 * the client did not select it, otherwise whether `null` there reaches `data`.
 */
function nullReachesData(ctx: BackboneExecutionContext, path: Path): boolean | undefined {
  let parentType: GraphQLNamedType = getDefinedRootType(ctx.schema, ctx.operation.operation);
  let selectionSets: SelectionSetNode[] = [ctx.operation.selectionSet];
  let type: GraphQLOutputType | undefined;
  let reaches = true;
  for (const segment of path) {
    if (typeof segment === 'number') {
      const list = type && getNullableType(type);
      if (!isListType(list)) {
        return undefined;
      }
      type = list.ofType as GraphQLOutputType;
    } else {
      if (type != null) {
        parentType = getNamedType(type);
      }
      const matches: SelectionSetNode[] = [];
      let fieldType: GraphQLOutputType | undefined;
      const collect = (selectionSet: SelectionSetNode, onType: GraphQLNamedType): void => {
        for (const selection of selectionSet.selections) {
          if (selection.kind === Kind.FIELD) {
            if ((selection.alias ?? selection.name).value !== segment) {
              continue;
            }
            if (isObjectType(onType) || isInterfaceType(onType)) {
              fieldType ??= onType.getFields()[selection.name.value]?.type;
            }
            if (selection.selectionSet) {
              matches.push(selection.selectionSet);
            }
            continue;
          }
          const fragment =
            selection.kind === Kind.FRAGMENT_SPREAD
              ? ctx.fragments[selection.name.value]
              : selection;
          if (fragment != null) {
            const condition = fragment.typeCondition?.name.value;
            collect(
              fragment.selectionSet,
              (condition != null ? ctx.schema.getType(condition) : undefined) ?? onType,
            );
          }
        }
      };
      for (const selectionSet of selectionSets) {
        collect(selectionSet, parentType);
      }
      if (fieldType == null) {
        return undefined;
      }
      type = fieldType;
      selectionSets = matches;
    }
    reaches &&= isNonNullType(type);
  }
  return reaches;
}

/**
 * Later mutation fields must not run once `data` is lost, as in graphql-js, or
 * once the client is gone. A failure that stops at a nullable field lets them run.
 */
export function abortLostMutation(ctx: BackboneExecutionContext, paths: readonly Path[]): void {
  if (
    ctx.operation.operation === 'mutation' &&
    (ctx.signal?.aborted || paths.some(path => path.length && nullReachesData(ctx, path)))
  ) {
    ctx.abortRemainingNodes = true;
  }
}

/** Clear values that a subgraph made from an input that it did not get. */
export function clearDiscardedFields(ctx: BackboneExecutionContext): void {
  if (!ctx.failedFields?.discarded.length) {
    return;
  }
  const discarded = new Set<string>();
  for (const { parent, leaf, paths } of ctx.failedFields.discarded) {
    parent[leaf] = null;
    for (const path of paths) {
      discarded.add(path.join('.'));
    }
  }
  // The subgraph can complain about the missing input too. The first error is
  // the one of the request that failed.
  const reported = new Set<string>();
  ctx.errors = (ctx.errors as GraphQLError[]).filter(error => {
    const path = error.path?.join('.') ?? '';
    if (!discarded.has(path)) {
      return true;
    }
    const isFirst = !reported.has(path);
    reported.add(path);
    return isFirst;
  });
}
