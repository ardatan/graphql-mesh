/**
 * Connectors arrow-method peel + registry dispatch.
 *
 * `splitArrowMethods` / no-arg peel is for string-interpolation keys
 * (`$request.headers.x->first`) without the full evaluator.
 * `applyArrowMethod` is the single table used by JSONSelection `evalPath` and by
 * `applyArrowMethods` (peel path).
 */

import type { JSONSelectionExtras, JSONSelectionVars } from './types.js';

/** Trailing no-arg methods `splitArrowMethods` may peel from interpolator keys. */
export const NO_ARG_ARROW_METHODS = new Set(['first', 'last', 'size']);

/**
 * Callbacks selection.ts supplies so handlers can evaluate nested exprs without
 * importing the evaluator module (avoids a cycle).
 */
export type ArrowMethodContext = {
  root: any;
  extras: JSONSelectionExtras;
  evalPath: (path: string, root: any, extras: JSONSelectionExtras) => any;
  evalAtBoundExpr: (expr: string, root: any, at: any, extras: JSONSelectionExtras) => any;
  evalMatchMethod: (
    left: any,
    rawArgs: string,
    root?: any,
    extras?: JSONSelectionExtras,
    vars?: JSONSelectionVars,
  ) => any;
  evalGetMethod: (left: any, rawArgs: string) => any;
  evalConnectorsLitExpr: (expr: string, root: any, extras: JSONSelectionExtras) => any;
  parseConnectorsLiteralArg: (rawArgs: string) => any;
  splitConnectorsLitItems: (inner: string) => string[];
};

export type ArrowMethodHandler = (
  left: any,
  rawArgs: string,
  ctx: ArrowMethodContext | undefined,
) => any;

function requireCtx(ctx: ArrowMethodContext | undefined, method: string): ArrowMethodContext {
  if (!ctx) {
    throw new Error(`Arrow method "${method}" requires an evaluation context`);
  }
  return ctx;
}

/** Own `length` for array-likes, bypassing Proxy get traps that project a `length` field. */
function arrayLikeLength(value: unknown): number | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const desc = Object.getOwnPropertyDescriptor(value, 'length');
  if (desc && typeof desc.value === 'number') {
    return desc.value;
  }
  let n = 0;
  while (Object.prototype.hasOwnProperty.call(value, n)) {
    n++;
  }
  return n;
}

/**
 * Registry: Connectors (and Mesh-compatible) arrow methods currently implemented
 * by the JSONSelection evaluator. Do not add names that are not already part of
 * that set.
 */
export const ARROW_METHOD_HANDLERS: Record<string, ArrowMethodHandler> = {
  first(left) {
    return Array.isArray(left) ? left[0] : left;
  },
  last(left) {
    return Array.isArray(left) ? (left.length ? left[left.length - 1] : undefined) : left;
  },
  size(left) {
    const arrLen = arrayLikeLength(left);
    if (arrLen != null) return arrLen;
    if (left && typeof left === 'object') return Object.keys(left).length;
    if (typeof left === 'string') return left.length;
    return 0;
  },
  slice(left, rawArgs) {
    if (!Array.isArray(left) && typeof left !== 'string') return left;
    const parts = rawArgs.split(',').map(s => s.trim());
    const start = parts[0] ? Number(parts[0]) : 0;
    const end = parts[1] != null && parts[1] !== '' ? Number(parts[1]) : undefined;
    return (left as any).slice(start, end);
  },
  split(left, rawArgs, ctx) {
    if (typeof left !== 'string') return left;
    const c = requireCtx(ctx, 'split');
    const parts = c.splitConnectorsLitItems(rawArgs);
    const sep = String(c.parseConnectorsLiteralArg(parts[0] ?? '""'));
    const limit =
      parts[1] != null && parts[1] !== ''
        ? Number(c.parseConnectorsLiteralArg(parts[1]))
        : undefined;
    return Number.isFinite(limit) ? left.split(sep, limit) : left.split(sep);
  },
  match(left, rawArgs, ctx) {
    const c = requireCtx(ctx, 'match');
    return c.evalMatchMethod(left, rawArgs, c.root, c.extras, c.extras.vars);
  },
  get(left, rawArgs, ctx) {
    return requireCtx(ctx, 'get').evalGetMethod(left, rawArgs);
  },
  entries(left) {
    if (left == null || typeof left !== 'object' || Array.isArray(left)) return [];
    return Object.keys(left).map(key => ({ key, value: left[key] }));
  },
  filter(left, rawArgs, ctx) {
    if (!Array.isArray(left)) return left;
    const c = requireCtx(ctx, 'filter');
    const elementExpr = rawArgs.trim();
    return left.filter(item => Boolean(c.evalAtBoundExpr(elementExpr, c.root, item, c.extras)));
  },
  ne(left, rawArgs, ctx) {
    const right = requireCtx(ctx, 'ne').parseConnectorsLiteralArg(rawArgs);
    if (right === null) return left != null;
    return left !== right;
  },
  eq(left, rawArgs, ctx) {
    const right = requireCtx(ctx, 'eq').parseConnectorsLiteralArg(rawArgs);
    if (right === null) return left == null;
    return left === right;
  },
  // Mesh helper (Apollo `has` is still future/non-public); already shipped.
  has(left, rawArgs, ctx) {
    if (left == null || typeof left !== 'object') return false;
    const key = String(requireCtx(ctx, 'has').parseConnectorsLiteralArg(rawArgs));
    return Object.prototype.hasOwnProperty.call(left, key) || key in (left as object);
  },
  and(left, rawArgs, ctx) {
    const c = requireCtx(ctx, 'and');
    let arg = rawArgs.trim();
    if (arg.startsWith('(') && arg.endsWith(')')) {
      arg = arg.slice(1, -1).trim();
    }
    return Boolean(left) && Boolean(c.evalPath(arg, c.root, c.extras));
  },
  contains(left, rawArgs, ctx) {
    if (!Array.isArray(left)) return false;
    return left.includes(requireCtx(ctx, 'contains').parseConnectorsLiteralArg(rawArgs));
  },
  map(left, rawArgs, ctx) {
    if (!Array.isArray(left)) return left;
    const c = requireCtx(ctx, 'map');
    const elementExpr = rawArgs.trim();
    return left.map(item => c.evalAtBoundExpr(elementExpr, c.root, item, c.extras));
  },
  joinNotNull(left, rawArgs) {
    if (!Array.isArray(left)) return left;
    const sepMatch = rawArgs.match(/^["'](.*)["']$/);
    const sep = sepMatch ? sepMatch[1] : ',';
    return left.filter(v => v != null).join(sep);
  },
  concat(left, rawArgs, ctx) {
    const c = requireCtx(ctx, 'concat');
    const right = c.evalConnectorsLitExpr(rawArgs.trim(), c.root, c.extras);
    const leftArr = Array.isArray(left) ? left : left == null ? [] : [left];
    const rightArr = Array.isArray(right) ? right : right == null ? [] : [right];
    return leftArr.concat(rightArr);
  },
  jsonStringify(left) {
    return JSON.stringify(left);
  },
  toString(left) {
    return left == null ? '' : String(left);
  },
};

export function hasArrowMethod(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(ARROW_METHOD_HANDLERS, name);
}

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

/** Dispatch one registered arrow method (with optional args + evaluation context). */
export function applyArrowMethod(
  method: string,
  left: any,
  rawArgs = '',
  ctx?: ArrowMethodContext,
): any {
  const handler = ARROW_METHOD_HANDLERS[method];
  if (!handler) {
    return left;
  }
  return handler(left, rawArgs, ctx);
}

/**
 * Apply peeled no-arg methods (`->first` / `->last` / `->size`) left to right.
 * Also used as the shared reduce entry for the registry.
 */
export function applyArrowMethods(
  methods: readonly string[],
  value: any,
  ctx?: ArrowMethodContext,
): any {
  return methods.reduce((val, method) => applyArrowMethod(method, val, '', ctx), value);
}
