import {
  getNamedType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { getDefDirectives } from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { getTypeResolveReference, setTypeResolveReference } from './resolve-reference.js';

export { getTypeResolveReference, setTypeResolveReference } from './resolve-reference.js';

function unwrapOutputType(type: GraphQLField<any, any>['type']) {
  let t: any = type;
  while (isNonNullType(t) || isListType(t)) {
    t = t.ofType;
  }
  return t;
}

function isListOutput(type: GraphQLField<any, any>['type']): boolean {
  let t: any = type;
  while (isNonNullType(t)) {
    t = t.ofType;
  }
  return isListType(t);
}

function getPath(obj: any, path: string[]): any {
  let cur = obj;
  for (const part of path) {
    if (cur == null || typeof cur !== 'object') {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

/**
 * Build Query-field args from a Mesh `@merge` `argsExpr` such as
 * `sku: $key.sku, variationId: $key.variation.id`.
 * Static (non-`$key`) fragments are left unset here; callers may merge
 * `additionalArgs` separately when needed.
 */
function argsFromMergeArgsExpr(argsExpr: string, reference: any): Record<string, any> {
  const args: Record<string, any> = {};
  // Top-level `name: value` pairs; values are `$key...` paths for entity hops.
  for (const rawPart of argsExpr.split(',')) {
    const part = rawPart.trim();
    if (!part) {
      continue;
    }
    const colon = part.indexOf(':');
    if (colon < 0) {
      continue;
    }
    const argName = part.slice(0, colon).trim();
    const valueExpr = part.slice(colon + 1).trim();
    const keyMatch = /^\$key(?:\.([\w.]+))?$/.exec(valueExpr);
    if (!keyMatch) {
      continue;
    }
    const pathStr = keyMatch[1];
    args[argName] = pathStr ? getPath(reference, pathStr.split('.')) : reference;
  }
  return args;
}

/**
 * Infer a singleton `@merge` argsExpr when Compose only stamped keyField / keyArg.
 * Mirrors `@graphql-tools/stitching-directives` singleton (non-list) synthesis.
 */
function inferMergeArgsExpr(
  field: GraphQLField<any, any>,
  mergeArgs: Record<string, any>,
): string | undefined {
  if (typeof mergeArgs.argsExpr === 'string' && mergeArgs.argsExpr.length) {
    return mergeArgs.argsExpr;
  }
  const keyField = typeof mergeArgs.keyField === 'string' ? mergeArgs.keyField : undefined;
  // Federation-style multi-field keyField (`"sku package"`) needs an explicit argsExpr.
  if (keyField && /\s/.test(keyField)) {
    return undefined;
  }
  const keyExpr = keyField ? `$key.${keyField}` : '$key';
  const keyArg =
    typeof mergeArgs.keyArg === 'string' && mergeArgs.keyArg.length
      ? mergeArgs.keyArg
      : field.args[0]?.name;
  if (!keyArg) {
    return undefined;
  }
  const argNames = keyArg.split('.');
  let expr = `${argNames[argNames.length - 1]}: ${keyExpr}`;
  for (let i = argNames.length - 2; i >= 0; i--) {
    expr = `${argNames[i]}: { ${expr} }`;
  }
  return expr;
}

interface EntityEntryPoint {
  field: GraphQLField<any, any>;
  /** Build args from the entity representation. */
  argsFromReference(reference: any): Record<string, any>;
  /**
   * Paths under the representation that must be present for this entry to match
   * (used for multi-key entity types). Empty means "always try; NonNull args decide".
   */
  requiredPaths: string[][];
}

function argsSatisfyNonNull(field: GraphQLField<any, any>, args: Record<string, any>): boolean {
  for (const arg of field.args as readonly GraphQLArgument[]) {
    if (!isNonNullType(arg.type)) {
      continue;
    }
    if (args[arg.name] == null) {
      return false;
    }
  }
  return true;
}

function referenceHasPaths(reference: any, paths: string[][]): boolean {
  for (const path of paths) {
    if (getPath(reference, path) == null) {
      return false;
    }
  }
  return true;
}

/**
 * Collect singleton Query entity entry fields: Federation `@lookup` and Mesh
 * `@merge` (non-list). List/batch `@merge` stays a plain Query field.
 */
function collectEntityEntryPoints(schema: GraphQLSchema): Map<string, EntityEntryPoint[]> {
  const queryType = schema.getQueryType();
  const byType = new Map<string, EntityEntryPoint[]>();
  if (!queryType) {
    return byType;
  }

  const push = (typeName: string, entry: EntityEntryPoint) => {
    let list = byType.get(typeName);
    if (!list) {
      list = [];
      byType.set(typeName, list);
    }
    list.push(entry);
  };

  for (const field of Object.values(queryType.getFields())) {
    if (isListOutput(field.type)) {
      continue;
    }
    const returnType = getNamedType(unwrapOutputType(field.type));
    if (!isObjectType(returnType)) {
      continue;
    }

    const directives = getDefDirectives(schema, field as any);
    const lookupDir = directives.find(d => d.name === 'lookup');
    const mergeDir = directives.find(d => d.name === 'merge');

    if (lookupDir) {
      const representationToArg = new Map<string, string>();
      const requiredPaths: string[][] = [];
      for (const arg of field.args) {
        const argDirectives = getDefDirectives(schema, arg as any);
        const isDir = argDirectives.find(d => d.name === 'is');
        const entityField =
          typeof isDir?.args?.field === 'string' && isDir.args.field.length
            ? isDir.args.field
            : arg.name;
        representationToArg.set(entityField, arg.name);
        // Only NonNull key args gate matching; optional lookup args may be absent.
        if (isNonNullType(arg.type) && /^[\w.]+$/.test(entityField)) {
          requiredPaths.push(entityField.split('.'));
        }
      }
      push(returnType.name, {
        field,
        requiredPaths,
        argsFromReference(reference) {
          const args: Record<string, any> = {};
          for (const [entityField, argName] of representationToArg) {
            args[argName] = /^[\w.]+$/.test(entityField)
              ? getPath(reference, entityField.split('.'))
              : reference?.[entityField];
          }
          return args;
        },
      });
      continue;
    }

    if (mergeDir) {
      const argsExpr = inferMergeArgsExpr(field, mergeDir.args || {});
      if (!argsExpr) {
        continue;
      }
      const nonNullArgNames = new Set(
        field.args.filter(a => isNonNullType(a.type)).map(a => a.name),
      );
      const requiredPaths: string[][] = [];
      for (const rawPart of argsExpr.split(',')) {
        const part = rawPart.trim();
        const colon = part.indexOf(':');
        if (colon < 0) {
          continue;
        }
        const argName = part.slice(0, colon).trim();
        const valueExpr = part.slice(colon + 1).trim();
        const keyMatch = /^\$key\.([\w.]+)$/.exec(valueExpr);
        // Only NonNull merge args gate matching so optional @requires extras
        // (e.g. User.totalProductsCreated) do not block a plain @key lookup.
        if (keyMatch?.[1] && nonNullArgNames.has(argName)) {
          requiredPaths.push(keyMatch[1].split('.'));
        }
      }
      push(returnType.name, {
        field,
        requiredPaths,
        argsFromReference(reference) {
          return argsFromMergeArgsExpr(argsExpr, reference);
        },
      });
    }
  }

  return byType;
}

/**
 * Pull the entity-type selection set from `_entities` field nodes (inline or
 * named fragments on the entity). Used so transport / wrapSchema resolvers see
 * a Query-field-shaped `info`, not the `_entities` field itself.
 */
function entitySelectionSetFromEntitiesInfo(
  info: GraphQLResolveInfo,
  typeName: string,
): SelectionSetNode | undefined {
  const fromSelections = (selections: readonly any[] | undefined): SelectionSetNode | undefined => {
    if (!selections) {
      return undefined;
    }
    for (const selection of selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const typeCondition = selection.typeCondition?.name.value;
        if (!typeCondition || typeCondition === typeName) {
          return selection.selectionSet;
        }
      }
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = info.fragments[selection.name.value];
        if (!fragment) {
          continue;
        }
        const typeCondition = fragment.typeCondition?.name.value;
        if (!typeCondition || typeCondition === typeName) {
          return fragment.selectionSet;
        }
      }
    }
    return undefined;
  };

  for (const fieldNode of info.fieldNodes) {
    const found = fromSelections(fieldNode.selectionSet?.selections);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * Build a ResolveInfo that looks like a call to the entity Query field so
 * wrapSchema / transport proxying resolvers delegate that field (and its entity
 * selection), not `Query._entities`.
 */
function lookupFieldResolveInfo(
  entitiesInfo: GraphQLResolveInfo,
  field: GraphQLField<any, any>,
  typeName: string,
): GraphQLResolveInfo {
  const queryType = entitiesInfo.schema.getQueryType();
  if (!queryType) {
    return entitiesInfo;
  }

  const selectionSet = entitySelectionSetFromEntitiesInfo(entitiesInfo, typeName);
  // Arguments come from the `args` object passed to the field resolver /
  // delegateToSchema; only the field name + entity selection matter on the AST.
  const fieldNode: FieldNode = {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: field.name },
    selectionSet,
  };

  return {
    ...entitiesInfo,
    fieldName: field.name,
    fieldNodes: [fieldNode],
    parentType: queryType,
    returnType: field.type,
    path: {
      prev: undefined,
      key: field.name,
      typename: queryType.name,
    },
  };
}

function pickEntryPoint(
  entries: EntityEntryPoint[],
  reference: any,
): { entry: EntityEntryPoint; args: Record<string, any> } | undefined {
  let best:
    | {
        entry: EntityEntryPoint;
        args: Record<string, any>;
        score: number;
      }
    | undefined;

  for (const entry of entries) {
    if (entry.requiredPaths.length && !referenceHasPaths(reference, entry.requiredPaths)) {
      continue;
    }
    const args = entry.argsFromReference(reference);
    if (!argsSatisfyNonNull(entry.field, args)) {
      continue;
    }
    // Prefer the entry whose required key paths cover the most of the representation.
    const score = entry.requiredPaths.length;
    if (!best || score > best.score) {
      best = { entry, args, score };
    }
  }

  return best ? { entry: best.entry, args: best.args } : undefined;
}

/**
 * Wire Federation Spec draft `@lookup` / `@is` and singleton Mesh `@merge`
 * entry fields into type-level `resolveReference` callbacks used by
 * `Query._entities`.
 *
 * Compose stamps multi-arg / nested-key `resolveReference` mappings as `@merge`
 * (argsExpr); serveSubgraph must honor those the same way as `@lookup`.
 * Multiple entry points on one type (e.g. Product by `id` vs `sku package`) are
 * selected from the representation's present key fields.
 *
 * List/batch `@merge` fields stay ordinary Query fields (not wired here).
 *
 * `@internal` args/fields stay on the executable schema; callers that print
 * `_service { sdl }` should filter them (see {@link ensureFederationServiceField}).
 */
export function wireLookupEntityResolvers(schema: GraphQLSchema): GraphQLSchema {
  const entriesByType = collectEntityEntryPoints(schema);
  if (!entriesByType.size) {
    return schema;
  }

  for (const [typeName, entries] of entriesByType) {
    const type = schema.getType(typeName);
    if (!type || !isObjectType(type)) {
      continue;
    }
    if (getTypeResolveReference(type)) {
      // Prefer an already-wired resolver (e.g. `@connect(entity: true)`).
      continue;
    }
    setTypeResolveReference(type, (reference, context, infoArg) => {
      const picked = pickEntryPoint(entries, reference);
      if (!picked) {
        // No matching entry: pass the representation through (Federation default).
        return reference;
      }
      const resolveInfo = lookupFieldResolveInfo(infoArg, picked.entry.field, typeName);
      return picked.entry.field.resolve?.(null, picked.args, context, resolveInfo);
    });
  }

  // Keep schema extensions markers for tests / tooling.
  const schemaDirectives = getDirectiveExtensions(schema) || {};
  (schema.extensions as any) = {
    ...(schema.extensions || {}),
    directives: schemaDirectives,
    meshLookupTypes: [...entriesByType.keys()],
  };

  return schema;
}
