import {
  defaultFieldResolver,
  getNamedType,
  GraphQLError,
  type GraphQLFieldResolver,
  type GraphQLResolveInfo,
} from 'graphql';
import {
  canReadByFieldName as canReadByFieldNameImport,
  canReadParentFieldName as canReadParentFieldNameImport,
  getStoredResponseKey as getStoredResponseKeyImport,
  getSubschema as getSubschemaImport,
  getUnpathedErrors as getUnpathedErrorsImport,
  isExternalObject as isExternalObjectImport,
  resolveExternalValue as resolveExternalValueImport,
  type ExternalObject,
} from '@graphql-tools/delegate';
import { getStitchingInfo } from '../getStitchingInfo.js';
import { resolveLocalFieldResult } from '../resolveLocalFieldResult.js';
import { BackboneStatus, getBackboneStatus } from './backboneStatus.js';
import { CLIENT_OWNED_TYPENAME_VALUE } from './execute/runtimeTypename.js';

// Capture live ESM bindings once (vitest export-getter tax).
const canReadByFieldName = canReadByFieldNameImport;
const getStoredResponseKey = getStoredResponseKeyImport;
const getSubschema = getSubschemaImport;
const getUnpathedErrors = getUnpathedErrorsImport;
const canReadParentFieldName = canReadParentFieldNameImport;
const isExternalObject = isExternalObjectImport;
const resolveExternalValue = resolveExternalValueImport;

function flattenResponsePath(path: GraphQLResolveInfo['path'] | undefined): Array<string | number> {
  const segments: Array<string | number> = [];
  let cur: typeof path = path;
  while (cur) {
    segments.push(cur.key);
    cur = cur.prev as typeof path;
  }
  return segments.reverse();
}

/**
 * Gateway default field resolver for stitched schemas (backbone era).
 *
 * Function name stays `defaultMergedResolver` so graphql-tools checks that key
 * off `resolve.name` (e.g. prepareGatewayDocument) still treat these fields as
 * default/proxy rather than additional resolvers.
 *
 * Unlike the classic leftover/`mergeFields` implementation in
 * `@graphql-tools/delegate`, this does **not** run merge plans at resolve time
 * - those nodes belong on the stitch plan. It:
 * - reads alias response keys on ExternalObjects (+ `resolveExternalValue`)
 * - falls back to literal field names (plain graphql-js semantics)
 * - runs `resolveLocalFieldResult` when the return type is merged, so
 *   property-only gateway locals (FlattenedTransactions.page) hydrate without
 *   a per-field `wrappedResolve`
 */
export const defaultMergedResolver: GraphQLFieldResolver<any, any> = function defaultMergedResolver(
  parent: ExternalObject | Record<string, any> | null | undefined,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
) {
  if (parent == null) {
    return null;
  }

  const value = readParentField(parent, args, context, info);
  return hydrateIfMerged(value, context, info);
};

function readParentField(
  parent: ExternalObject | Record<string, any>,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
): any {
  if (!isExternalObject(parent)) {
    // Prefer alias key when delegated/plain data was stored under the response key.
    const responseKey = info.fieldNodes[0]?.alias?.value ?? info.fieldName;
    if (
      responseKey === '__typename' &&
      responseKey !== info.fieldName &&
      CLIENT_OWNED_TYPENAME_VALUE in parent
    ) {
      return (parent as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_VALUE];
    }
    if (
      responseKey !== info.fieldName &&
      Object.prototype.hasOwnProperty.call(parent, responseKey)
    ) {
      return parent[responseKey];
    }
    return defaultFieldResolver(parent, args, context, info);
  }

  const responseKey = getStoredResponseKey(info);

  if (
    responseKey === '__typename' &&
    responseKey !== info.fieldName &&
    CLIENT_OWNED_TYPENAME_VALUE in parent
  ) {
    return (parent as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_VALUE];
  }

  if (Object.prototype.hasOwnProperty.call(parent, responseKey)) {
    return resolveExternalValue(
      parent[responseKey],
      getUnpathedErrors(parent),
      getSubschema(parent, responseKey),
      context,
      info,
    );
  }

  if (
    canReadByFieldName(info, responseKey) &&
    canReadParentFieldName(parent, info) &&
    Object.prototype.hasOwnProperty.call(parent, info.fieldName)
  ) {
    return defaultFieldResolver(parent, args, context, info);
  }

  // Missing leaf on ExternalObject: surface stamped UNPATHED_ERRORS (merge
  // failures / "no thing") with gateway field locations. Subgraph nullability
  // bubbles alone fall through as `undefined` so graphql-js re-emits
  // "Cannot return null…" with client query locations (proxies errors on object).
  const unpathed = getUnpathedErrors(parent);
  if (!unpathed?.length) {
    return undefined;
  }
  const fieldPath = flattenResponsePath(info.path);
  const isNullabilityBubble = (e: { message?: unknown }) =>
    String(e?.message ?? '').includes('Cannot return null for non-nullable field');
  const pathMatchesField = (ep: readonly (string | number)[] | null | undefined) => {
    if (ep == null || ep.length !== fieldPath.length) {
      return false;
    }
    for (let i = 0; i < ep.length; i++) {
      if (ep[i] !== fieldPath[i]) {
        return false;
      }
    }
    return true;
  };
  // Prefer an exact path match so a preceding pathless error cannot steal the
  // field-specific message/extensions; fall back to pathless only if needed.
  let mergeFailure = unpathed.find(e => {
    if (isNullabilityBubble(e)) {
      return false;
    }
    return pathMatchesField(e?.path);
  });
  if (!mergeFailure) {
    mergeFailure = unpathed.find(e => {
      if (isNullabilityBubble(e)) {
        return false;
      }
      const ep = e?.path;
      return ep == null || ep.length === 0;
    });
  }
  if (!mergeFailure) {
    return undefined;
  }
  throw new GraphQLError(mergeFailure.message, {
    nodes: info.fieldNodes,
    path: fieldPath,
    originalError: mergeFailure instanceof Error ? mergeFailure : undefined,
    extensions: mergeFailure.extensions,
  });
}

function hydrateIfMerged(value: any, context: Record<string, any>, info: GraphQLResolveInfo): any {
  // Backbone plan already hydrated ExternalObjects — do not re-enter classic
  // resolveLocalFieldResult / mergeFields (would drop alias keys / re-fetch).
  // Plain stubs from property-only locals (e.g. PersonCreated.person → `{ id }`)
  // still need hydration when the plan could not emit a merge continue (single
  // owning subschema → empty targetSubschemas for that source).
  // Prefer EXECUTING over a leftover HYDRATED on a reused context so mid-plan
  // stubs still hydrate; after the plan, skip re-hydration only for
  // ExternalObjects the plan already completed.
  const status = getBackboneStatus(context);
  if (status === BackboneStatus.EXECUTING || status === BackboneStatus.HYDRATED) {
    if (value == null) {
      return value;
    }
    if (isExternalObject(value)) {
      return value;
    }
    // Plain stubs still fall through to resolveLocalFieldResult below.
  }
  const stitchingInfo = getStitchingInfo(info.schema);
  if (stitchingInfo == null || value == null) {
    return value;
  }
  const returnTypeName = getNamedType(info.returnType).name;
  if (stitchingInfo.mergedTypes[returnTypeName] == null) {
    return value;
  }
  const provided = stitchingInfo.localFields?.get(returnTypeName);
  return resolveLocalFieldResult(value, context, info, stitchingInfo, provided);
}
