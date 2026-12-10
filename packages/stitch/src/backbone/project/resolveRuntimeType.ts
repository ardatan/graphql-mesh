import {
  isObjectType,
  type FieldNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
} from 'graphql';
import { getGraphQLResolveInfo } from '@graphql-tools/delegate';
import { resolveAbstractObjectTypeSync } from '../execute/resolveAbstractType.js';
import { readRuntimeTypename, readStoredRuntimeTypename } from '../execute/runtimeTypename.js';
import type { ProjectionFieldTypeMeta } from '../plan/projection/types.js';
import { responsePathCacheKey } from './paths.js';
import type { ProjectionWalkCtx } from './walkContext.js';

/**
 * Resolve the concrete object type for a composite value using plan-time
 * membership sets and the same sync resolveType/isTypeOf fallback as before.
 */
export function resolveConcreteObjectType(
  ctx: ProjectionWalkCtx,
  meta: ProjectionFieldTypeMeta,
  value: Record<string, any>,
  fieldNodes: FieldNode[],
  responsePath: ReadonlyArray<string | number> | null,
  parentType?: GraphQLNamedType,
  declaredReturnType?: GraphQLOutputType,
): GraphQLObjectType | undefined | null {
  const runtimeTypeName = meta.namedTypeName;
  if (meta.typeKind === 'object' && runtimeTypeName) {
    const t = ctx.schema.getType(runtimeTypeName);
    return isObjectType(t) ? t : undefined;
  }

  if (meta.typeKind !== 'interface' && meta.typeKind !== 'union') {
    if (typeof value.__typename === 'string') {
      const t = ctx.schema.getType(value.__typename);
      return isObjectType(t) ? t : undefined;
    }
    return undefined;
  }

  const possible = meta.possibleTypeNames;
  const stored = readStoredRuntimeTypename(value);
  if (stored != null) {
    const t = ctx.schema.getType(stored);
    if (isObjectType(t)) {
      return t;
    }
    if (t == null) {
      return null;
    }
  }

  if (typeof value.__typename === 'string') {
    const name = value.__typename;
    const t = ctx.schema.getType(name);
    if (isObjectType(t)) {
      if (possible && !possible.includes(name)) {
        return null;
      }
      return t;
    }
    if (t == null) {
      return null;
    }
    // else: __typename is still an interface (@interfaceObject)
  }

  const abstractType = meta.abstractType;
  if (abstractType == null) {
    return undefined;
  }

  // Cache resolveType/isTypeOf by response site so a throw-then-succeed
  // resolver cannot drop the first-pass error on the trackPaths replay.
  const cacheKey = responsePathCacheKey(
    responsePath,
    fieldNodes[0]?.alias?.value ?? fieldNodes[0]?.name.value ?? abstractType.name,
  );
  const cached = ctx.resolveTypeCache.get(cacheKey);
  if (cached != null) {
    if (cached.ok === false) {
      throw cached.error;
    }
    return cached.type;
  }

  let path: { prev: any; key: string | number; typename: string | undefined } | undefined;
  if (responsePath != null) {
    for (const key of responsePath) {
      path = { prev: path, key, typename: undefined };
    }
  }
  try {
    const resolved = resolveAbstractObjectTypeSync(
      ctx.schema,
      abstractType as any,
      value,
      ctx.contextValue,
      getGraphQLResolveInfo({
        schema: ctx.schema,
        fragments: ctx.fragments,
        variableValues: ctx.variableValues,
        fieldNodes,
        fieldName: fieldNodes[0]?.name.value ?? '',
        returnType: declaredReturnType ?? meta.outputType ?? (abstractType as any),
        parentType: (parentType as GraphQLObjectType | undefined) ?? (abstractType as any),
        path,
        rootValue: ctx.executionRoot,
        operation: ctx.operation,
      } as any)!,
    );
    ctx.resolveTypeCache.set(cacheKey, { ok: true, type: resolved });
    return resolved;
  } catch (err) {
    ctx.resolveTypeCache.set(cacheKey, { ok: false, error: err });
    throw err;
  }
}

export function runtimeTypenameOf(
  value: Record<string, unknown>,
  objectType: GraphQLObjectType,
): string {
  return readRuntimeTypename(value) ?? objectType.name;
}
