import { getNullableType, isListType, type DirectiveNode } from 'graphql';
import { type Subschema } from './Subschema.js';
import { type DelegationContext, type StitchingInfo } from './types.js';

/**
 * Whether `@defer` stays in the request sent to this subschema.
 *
 * `defer: true` forwards it. A local executable schema with no `executor` is run by Stitching's own
 * executor, which can stream `@defer`, so the deferred fields are resolved inside that schema with
 * the object it returned. Fields of other subschemas are loaded by key.
 */
export function shouldForwardDefer(delegationContext: DelegationContext<any>): boolean {
  // Subscription results are already a stream of events. A forwarded `@defer`
  // patch arrives as another event, so the gateway keeps `@defer` itself.
  if (delegationContext.operation === 'subscription' || isStreamedRootList(delegationContext)) {
    return false;
  }
  const config = delegationContext.subschemaConfig;
  // Local executable schemas have a config and no executor. Stitching runs
  // those with its own executor, which can stream `@defer`.
  const forward = config?.defer ?? (config != null && config.executor == null);
  return forward && !isMergeRequest(delegationContext);
}

/**
 * The result of a request that loads more fields of an entity is copied onto the entity, so later
 * payloads of that request would not arrive there.
 */
function isMergeRequest({
  skipTypeMerging,
  subschemaConfig,
  fieldName,
}: DelegationContext<any>): boolean {
  const merge = subschemaConfig?.merge;
  if (!skipTypeMerging || merge == null) {
    return false;
  }
  for (const typeName in merge) {
    const config = merge[typeName];
    if (
      config?.fieldName === fieldName ||
      config?.entryPoints?.some(entryPoint => entryPoint.fieldName === fieldName)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A custom executor may not support `@defer`. When this subschema does not
 * forward `@defer` and does not merge, the deferred fields are requested
 * together with the rest of the selection, without `@defer`. The gateway
 * resolver then sees the same parent as a query without `@defer`. The first
 * payload waits for those fields. `defer: true` avoids that wait when the
 * executor can stream.
 */
export function shouldRequestDeferredFieldsWithParent(
  delegationContext: DelegationContext<any>,
): boolean {
  const config = delegationContext.subschemaConfig;
  if (config?.executor == null || config.defer === true) {
    return false;
  }
  if (delegationContext.operation === 'subscription') {
    return false;
  }
  return !subschemaTakesPartInTypeMerging(delegationContext);
}

function subschemaTakesPartInTypeMerging(delegationContext: DelegationContext<any>): boolean {
  const merge = delegationContext.subschemaConfig?.merge;
  if (merge != null) {
    for (const typeName in merge) {
      if (merge[typeName] != null) {
        return true;
      }
    }
  }
  const stitchingInfo = delegationContext.info?.schema.extensions?.stitchingInfo as
    StitchingInfo | undefined;
  const subschema = delegationContext.subschema as Subschema | undefined;
  if (stitchingInfo?.mergedTypes == null || subschema == null) {
    return false;
  }
  for (const typeName in stitchingInfo.mergedTypes) {
    const merged = stitchingInfo.mergedTypes[typeName];
    if (merged == null) {
      continue;
    }
    if (merged.targetSubschemas?.get(subschema)?.length) {
      return true;
    }
    // Another subschema can merge into a type this subschema returned, even
    // when this subschema has no merge entry of its own.
    for (const targets of merged.targetSubschemas?.values() ?? []) {
      if (targets.includes(subschema)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True when the delegated field is a list with `@stream`. Stitching passes on its items one by one, and
 * does not read payloads for nested `@defer` or `@stream` from that response.
 */
export function isStreamedRootList({
  operation,
  returnType,
  info,
}: DelegationContext<any>): boolean {
  return (
    operation === 'query' &&
    isListType(getNullableType(returnType)) &&
    info?.fieldNodes?.some(({ directives }) => hasStreamDirective(directives)) === true
  );
}

export function hasStreamDirective(directives: ReadonlyArray<DirectiveNode> | undefined): boolean {
  if (directives == null) {
    return false;
  }
  for (let i = 0; i < directives.length; i++) {
    if (directives[i]!.name.value === 'stream') {
      return true;
    }
  }
  return false;
}
