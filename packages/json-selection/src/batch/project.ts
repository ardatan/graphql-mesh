/**
 * When `$batch` is a list of parent / entity objects, `$batch.field` collects that
 * field from each item (Connectors entity batch + `@resolveTo` batch hops).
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
        // Array.prototype (e.g. `$batch.length` → `[10, 20]`, not `2`).
        const anyHasOwn = target.some(
          item => item != null && Object.prototype.hasOwnProperty.call(item, prop),
        );
        if (anyHasOwn) {
          const out: any[] = [];
          for (const item of target) {
            out.push(item?.[prop]);
          }
          return out;
        }
        if (prop === 'length' || prop in Array.prototype) {
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const out: any[] = [];
        for (const item of target) {
          out.push(item?.[prop]);
        }
        return out;
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as Record<string, any>;
}

/** @deprecated Use {@link projectBatchVar}. Kept for stitch `@resolveTo` imports. */
export const resolveToBatchVar = projectBatchVar;
