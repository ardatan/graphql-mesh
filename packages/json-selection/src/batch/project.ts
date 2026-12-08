/**
 * When `$batch` is a list of parent / entity objects, `$batch.field` collects that
 * field from each item (Connectors entity batch + `@resolveTo` batch hops).
 * Nested paths (`$batch.organization.id`) keep projecting per representation.
 * `JSON.stringify($batch)` uses a real array via `toJSON` so own `length` fields
 * do not collapse the serialized list.
 */
export function projectBatchVar(parents: Record<string, any>[]): Record<string, any> {
  return new Proxy(parents, {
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
        // Whole-batch stringify only: materialize a real array so own `length`
        // fields do not collapse `JSON.stringify($batch)` to `[]`.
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
}

/** Continue `$batch.a.b` after projecting `a` into a per-item value list. */
function projectBatchContinuation(values: any[]): any {
  if (
    values.some(
      v =>
        v != null &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.getPrototypeOf(v) === Object.prototype,
    )
  ) {
    return projectBatchVar(values as Record<string, any>[]);
  }
  return values;
}
