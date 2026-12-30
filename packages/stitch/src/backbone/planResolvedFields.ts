/**
 * Keys written by backbone Island / plan execution on a parent object.
 * GraphQL completion must reuse these values instead of re-running local
 * resolvers (avoids double-prefix e.g. User:User:Ada). Classic subscription
 * payloads never receive this stamp, so their explicit resolvers still run.
 */
export const PLAN_RESOLVED_KEYS = Symbol.for('graphql-tools.stitch.planResolvedKeys');

export function markPlanResolvedField(parent: object, responseKey: string): void {
  let keys = (parent as any)[PLAN_RESOLVED_KEYS] as Set<string> | undefined;
  if (!keys) {
    keys = new Set();
    Object.defineProperty(parent, PLAN_RESOLVED_KEYS, {
      value: keys,
      writable: true,
      configurable: true,
    });
  }
  keys.add(responseKey);
}

export function isPlanResolvedField(parent: object, responseKey: string): boolean {
  const keys = (parent as any)[PLAN_RESOLVED_KEYS] as Set<string> | undefined;
  return keys?.has(responseKey) === true;
}

/**
 * Copy plan-resolved key stamps across projection (only keys present on `to`).
 * `clientResponseKeys` maps an internal name on `from` to the name `to` uses.
 */
export function copyPlanResolvedFields(
  from: object,
  to: object,
  clientResponseKeys?: ReadonlyMap<string, string>,
): void {
  if (!(PLAN_RESOLVED_KEYS in from)) {
    return;
  }
  const src = (from as any)[PLAN_RESOLVED_KEYS] as Set<string>;
  const next = new Set<string>();
  for (const k of src) {
    const key = clientResponseKeys?.get(k) ?? k;
    if (Object.prototype.hasOwnProperty.call(to, key)) {
      next.add(key);
    }
  }
  if (!next.size) {
    return;
  }
  Object.defineProperty(to, PLAN_RESOLVED_KEYS, {
    value: next,
    writable: true,
    configurable: true,
  });
}
