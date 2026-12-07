import { isDangerousObjectKey } from '@graphql-tools/utils';

/**
 * Own-property write that cannot pollute Object.prototype.
 * Uses defineProperty (not `obj[key]=`) so CodeQL does not treat this as a
 * prototype-polluting assignment sink.
 *
 * `__proto__` is rejected. `constructor` and `prototype` are valid GraphQL
 * response keys and are written via defineProperty (safe; does not assign
 * through the prototype chain).
 */
export function setOwnProp(obj: Record<PropertyKey, any>, key: PropertyKey, value: unknown): void {
  // Path-write helpers reject all isDangerousObjectKey names. setOwnProp only
  // rejects __proto__: defineProperty cannot pollute via constructor/prototype.
  if (typeof key === 'string' && isDangerousObjectKey(key) && key === '__proto__') {
    return;
  }
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
