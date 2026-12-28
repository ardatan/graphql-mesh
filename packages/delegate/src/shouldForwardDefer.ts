import { type Subschema } from './Subschema.js';
import { type DelegationContext, type StitchingInfo } from './types.js';

/**
 * Whether `@defer` stays in the request sent to this subschema.
 *
 * `defer: true` keeps the current forward path. A local executable schema with
 * no `executor` is run by Mesh's own executor, which can stream `@defer`, so
 * the deferred fields are resolved inside that schema with the object it
 * returned. Subscriptions stay gateway-owned. A subschema that takes part in
 * type merging also stays gateway-owned until mixed fragments can be split:
 * forwarding there leaves fields of other subschemas waiting on a patch that
 * never arrives.
 */
export function shouldForwardDefer(delegationContext: DelegationContext<any>): boolean {
  const config = delegationContext.subschemaConfig;
  if (config?.defer != null) {
    return config.defer;
  }
  if (delegationContext.operation === 'subscription') {
    return false;
  }
  if (config?.executor != null) {
    return false;
  }
  return !subschemaTakesPartInTypeMerging(delegationContext);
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
  if (shouldForwardDefer(delegationContext)) {
    return false;
  }
  if (delegationContext.operation === 'subscription') {
    return false;
  }
  const config = delegationContext.subschemaConfig;
  if (config?.defer === true || config?.executor == null) {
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
