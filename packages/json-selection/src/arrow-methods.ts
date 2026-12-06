/**
 * Peel and apply trailing no-arg Connectors arrow methods (`->first` / `->last` / `->size`).
 *
 * Used by string interpolation for `$request.headers.x->first` without depending on the
 * full JSONSelection evaluator (and without creating a connect <-> string-interpolation cycle).
 */

export const NO_ARG_ARROW_METHODS = new Set(['first', 'last', 'size']);

/**
 * Peel trailing Connectors-style `->first` / `->last` / `->size` (no args) from a key.
 */
export function splitArrowMethods(rawKey: string): {
  key: string;
  arrowMethods: string[];
} {
  const methods: string[] = [];
  let key = rawKey;
  while (true) {
    const idx = key.lastIndexOf('->');
    if (idx < 0) {
      break;
    }
    const method = key.slice(idx + 2);
    if (!NO_ARG_ARROW_METHODS.has(method)) {
      break;
    }
    methods.unshift(method);
    key = key.slice(0, idx);
  }
  return { key, arrowMethods: methods };
}

/**
 * Apply peeled `->first` / `->last` / `->size` methods to a looked-up value.
 */
export function applyArrowMethods(methods: readonly string[], value: any): any {
  return methods.reduce((val, method) => {
    if (method === 'first') {
      return Array.isArray(val) ? val[0] : val;
    }
    if (method === 'last') {
      return Array.isArray(val) ? (val.length ? val[val.length - 1] : undefined) : val;
    }
    if (method === 'size') {
      if (Array.isArray(val)) {
        const desc = Object.getOwnPropertyDescriptor(val, 'length');
        if (desc && typeof desc.value === 'number') {
          return desc.value;
        }
        let n = 0;
        while (Object.prototype.hasOwnProperty.call(val, n)) {
          n++;
        }
        return n;
      }
      if (val && typeof val === 'object') {
        return Object.keys(val).length;
      }
      if (typeof val === 'string') {
        return val.length;
      }
      return 0;
    }
    return val;
  }, value);
}
