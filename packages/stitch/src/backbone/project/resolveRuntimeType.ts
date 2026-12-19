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
import { noteNeedsPathPass } from './paths.js';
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
    const runtime = readRuntimeTypename(value);
    if (runtime != null) {
      const t = ctx.schema.getType(runtime);
      return isObjectType(t) ? t : undefined;
    }
    return undefined;
  }

  const possible = meta.possibleTypeNames;
  const stored = readStoredRuntimeTypename(value);
  if (stored != null) {
    const t = ctx.schema.getType(stored);
    if (isObjectType(t)) {
      if (possible && !possible.includes(stored)) {
        return null;
      }
      return t;
    }
    if (t == null) {
      return null;
    }
  }

  // Skip client-owned enumerable `__typename` (readRuntimeTypename ignores it).
  const runtime = readRuntimeTypename(value);
  if (runtime != null) {
    const t = ctx.schema.getType(runtime);
    if (isObjectType(t)) {
      if (possible && !possible.includes(runtime)) {
        return null;
      }
      return t;
    }
    if (t == null) {
      return null;
    }
    // else: runtime name is still an interface (@interfaceObject)
  }

  const abstractType = meta.abstractType;
  if (abstractType == null) {
    return undefined;
  }

  if (responsePath == null && !ctx.trackPaths && meta.callbackPath) {
    // Plan marked this field as able to call resolveType or isTypeOf. Those
    // callbacks need the response path, so defer them to the path pass.
    noteNeedsPathPass(ctx);
    return undefined;
  }

  let path: { prev: any; key: string | number; typename: string | undefined } | undefined;
  if (responsePath != null) {
    for (const key of responsePath) {
      path = { prev: path, key, typename: undefined };
    }
  }
  // No sticky resolveType cache on the hot path — Map/key traffic for rare
  // throw-then-succeed resolvers is not worth federation Hz (CR trade-off).
  return resolveAbstractObjectTypeSync(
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
}

export function runtimeTypenameOf(
  value: Record<string, unknown>,
  objectType: GraphQLObjectType,
): string {
  return readRuntimeTypename(value) ?? objectType.name;
}
