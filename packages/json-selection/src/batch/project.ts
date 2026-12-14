/**
 * When `$batch` is a list of parent / entity objects, `$batch.field` collects that
 * field from each item (Connectors entity batch + `@resolveTo` batch nodes).
 * Nested paths (`$batch.organization.id`) keep projecting per representation.
 * `JSON.stringify($batch)` should go through `materializeBatchProxies` (HTTP body
 * path) so own `length` / `toJSON` fields do not collapse the serialized list.
 */

const batchProxyTargets = new WeakMap<object, Record<string, any>[]>();

export function projectBatchVar(parents: Record<string, any>[]): Record<string, any> {
  const proxy = new Proxy(parents, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string') {
        // Prefer projecting own parent fields even when the name collides with
        // Array.prototype / JSON helpers (e.g. `$batch.length`, `$batch.toJSON`).
        const anyHasOwn = target.some(
          item => item != null && Object.prototype.hasOwnProperty.call(item, prop),
        );
        if (anyHasOwn) {
          const out: any[] = [];
          for (const item of target) {
            out.push(item?.[prop]);
          }
          return projectBatchContinuation(out);
        }
        // Whole-batch stringify helper when items do not own `toJSON`.
        if (prop === 'toJSON') {
          return () => target.slice();
        }
        if (prop === 'length' || prop in Array.prototype) {
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const out: any[] = [];
        for (const item of target) {
          out.push(item?.[prop]);
        }
        return projectBatchContinuation(out);
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as Record<string, any>;
  batchProxyTargets.set(proxy as object, parents);
  return proxy;
}

/**
 * Replace `$batch` projection proxies with real arrays (deep) so HTTP
 * `JSON.stringify` cannot read projected `length` / non-callable `toJSON`.
 * Non-plain objects (`Date`, class instances) are kept so `toJSON` / ISO
 * serialization still works for non-batch body fields.
 */
export function materializeBatchProxies(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const target = batchProxyTargets.get(value as object);
  if (target) {
    return target.slice().map(item => materializeBatchProxies(item, seen));
  }
  if (seen.has(value as object)) {
    return value;
  }
  seen.add(value as object);
  if (Array.isArray(value)) {
    return value.map(item => materializeBatchProxies(item, seen));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(record)) {
    out[key] = materializeBatchProxies(record[key], seen);
  }
  return out;
}

/** Continue `$batch.a.b` after projecting `a` into a per-item value list. */
function projectBatchContinuation(values: any[]): any {
  if (values.some(isPlainObject)) {
    return projectBatchVar(values as Record<string, any>[]);
  }
  return values;
}

/** Ordinary `{}` or null-prototype maps (inline `_entities` literals under graphql 16). */
function isPlainObject(v: unknown): v is Record<string, any> {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
