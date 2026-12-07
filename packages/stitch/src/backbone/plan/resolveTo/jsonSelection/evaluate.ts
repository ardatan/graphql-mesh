import { applySelection, type JSONSelectionExtras } from '@graphql-mesh/json-selection';

/** When `$batch` is a parent list, `$batch.field` collects that field from each parent. */
export function resolveToBatchVar(parents: Record<string, any>[]): Record<string, any> {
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

export function resolveToSelectionVars(
  resolverData: Record<string, any>,
  batch?: unknown,
): NonNullable<JSONSelectionExtras['vars']> {
  const vars: NonNullable<JSONSelectionExtras['vars']> = {
    args: resolverData.args ?? Object.create(null),
    thisValue: resolverData.root,
    env: resolverData.env ?? Object.create(null),
    context: resolverData.context,
  };
  if (batch !== undefined) {
    vars.batch = Array.isArray(batch)
      ? resolveToBatchVar(batch as Record<string, any>[])
      : (batch as Record<string, any>);
  }
  return vars;
}

/** Evaluate a Connectors-style JSONSelection for `@resolveTo` (args or result mapping). */
export function applyResolveToJsonSelection(
  selection: string | undefined,
  resolverData: Record<string, any>,
  payloadRoot: unknown = Object.create(null),
  batch?: unknown,
): unknown {
  if (selection == null || !String(selection).trim()) {
    return undefined;
  }
  return applySelection(String(selection).trim(), payloadRoot, {
    vars: resolveToSelectionVars(resolverData, batch),
  });
}
