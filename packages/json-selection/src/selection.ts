/**
 * Pure JSONSelection evaluator shared by Connect transport, stitch resolveTo,
 * and string-interpolation arrow helpers.
 */

import { applyArrowMethod, hasArrowMethod, type ArrowMethodContext } from './arrow-methods.js';
import { applyFallbackOperator, splitFallbackOperator } from './fallback-operators.js';
import type { JSONSelectionExtras, JSONSelectionVars } from './types.js';

export function evalConnectorsVarExpr(expr: string, vars: JSONSelectionVars): any {
  const trimmed = expr.trim();
  // Only a complete `$()` literal (balanced paren is the whole expr). Chains such as
  // `$("mesh")->jsonStringify()` must fall through to method handling.
  if (trimmed.startsWith('$(')) {
    const closed = findBalancedParenClose(trimmed, 1);
    if (closed === trimmed.length - 1) {
      try {
        return JSON.parse(trimmed.slice(2, -1));
      } catch {
        return trimmed.slice(2, -1);
      }
    }
  }
  // Method chains share `evalPath` (match / get / joinNotNull / jsonStringify / toString / …).
  // `$` / `$.x` in match arms use the same root as the left operand (`$args…` -> args,
  // `$this…` -> thisValue).
  if (splitConnectorsMethodCall(trimmed)) {
    const root = trimmed.startsWith('$args')
      ? (vars.args ?? {})
      : trimmed.startsWith('$this')
        ? (vars.thisValue ?? {})
        : (vars.thisValue ?? vars.args ?? {});
    return evalPath(trimmed, root, { vars });
  }
  if (trimmed.startsWith('$')) {
    return lookupVar(trimmed, vars);
  }
  return trimmed;
}

/**
 * Unbraced Connectors / queryParams expression entry:
 * `$args.x`, `$args.ids->joinNotNull(",")`, `$("lit")`, or a quoted/bare static literal.
 * Braced Mesh templates (`{$args.x}`) stay with string-interpolation / Connect resolveTemplate.
 */
export function evalConnectorsExpr(expr: string, vars: JSONSelectionVars): any {
  const trimmed = expr.trim();
  if (trimmed.startsWith('$')) {
    return evalConnectorsVarExpr(trimmed, vars);
  }
  // Leading quoted literal with one or more methods: `"mesh"->toString()->jsonStringify()`.
  // Do not use last-arrow split here; that would leave `"mesh"->toString()` as the left
  // operand and fail the quote check. Wrap only the leading literal in `$()`.
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    let i = 1;
    while (i < trimmed.length) {
      if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
        i += 2;
        continue;
      }
      if (trimmed[i] === quote) {
        break;
      }
      i++;
    }
    if (i < trimmed.length) {
      const lit = trimmed.slice(0, i + 1);
      // Allow `"mesh" ->jsonStringify()` (space before the first arrow).
      const rest = trimmed.slice(i + 1).trimStart();
      if (rest.startsWith('->')) {
        return evalConnectorsVarExpr(`$(${lit})${rest}`, vars);
      }
    }
  }
  return trimmed.replace(/^["']|["']$/g, '');
}

export function lookupVar(path: string, vars: JSONSelectionVars): any {
  const rootMatch = path.match(/^(\$[A-Za-z_][\w]*)([\s\S]*)$/);
  if (!rootMatch) {
    return undefined;
  }
  const root = rootMatch[1];
  let cur: any;
  switch (root) {
    case '$args':
      cur = vars.args;
      break;
    case '$this':
      cur = vars.thisValue;
      break;
    case '$batch':
      // Entity / `@resolveTo` batch keys. Do not fall back to `$this` - missing
      // `vars.batch` must evaluate as undefined so callers cannot silently N+1.
      cur = vars.batch;
      break;
    case '$env':
      cur = vars.env;
      break;
    case '$context':
      cur = vars.context;
      break;
    case '$config':
      cur = vars.config || {};
      break;
    default:
      return undefined;
  }
  for (const segment of tokenizeVarPath(rootMatch[2])) {
    if (cur == null) return undefined;
    cur = cur[segment];
  }
  return cur;
}

/** `.foo`, `["a.b"]`, `['x']` path segments after `$args` / `$this`. */
export function tokenizeVarPath(rest: string): string[] {
  const segments: string[] = [];
  let i = 0;
  while (i < rest.length) {
    if (rest[i] === '.') {
      i++;
      let ident = '';
      while (i < rest.length && /[A-Za-z0-9_]/.test(rest[i])) {
        ident += rest[i];
        i++;
      }
      if (ident) segments.push(ident);
      continue;
    }
    if (rest[i] === '[') {
      i++;
      const quote = rest[i] === '"' || rest[i] === "'" ? rest[i] : null;
      if (quote) {
        i++;
        let key = '';
        while (i < rest.length && rest[i] !== quote) {
          if (rest[i] === '\\' && i + 1 < rest.length) {
            key += rest[i + 1];
            i += 2;
            continue;
          }
          key += rest[i];
          i++;
        }
        if (rest[i] === quote) i++;
        if (rest[i] === ']') i++;
        segments.push(key);
      } else {
        let key = '';
        while (i < rest.length && rest[i] !== ']') {
          key += rest[i];
          i++;
        }
        if (rest[i] === ']') i++;
        segments.push(key);
      }
      continue;
    }
    break;
  }
  return segments;
}

/**
 * Minimal selection evaluator:
 * - `id name` field picks
 * - `alias: path` aliases
 * - nested `field { a b }`
 * - `$` / `$root` for root
 * - `$status`
 * - `$response.headers.x` (Apollo multi-value array; use `->first`)
 * - `$ <fields>` - merge root with mapped fields (Mesh `exposeResponseMetadata`)
 *
 * Mesh-only `_response` fields (url / statusText / full headers map) are filled after
 * selection - Apollo has no `$request.url` / `$statusText` / whole-headers var.
 */
export function applySelection(selection: string, root: any, extras: JSONSelectionExtras): any {
  const trimmed = selection.trim();
  if (!trimmed) {
    return root;
  }
  if (trimmed === '$' || trimmed === '$root') {
    return root;
  }
  // `$()` expressions (incl. multiline `$({ … })` / `$(null)`) evaluate as a whole so
  // JSON array envelopes (TJSON) are not mistaken for GraphQL list roots.
  // Trailing NamedSelection (`$($args.user) { id }`) stays on evalSubSelection.
  if (trimmed.startsWith('$(')) {
    const closed = findBalancedParenClose(trimmed, 1);
    if (closed > 0) {
      const after = trimmed.slice(closed + 1).trim();
      if (after.startsWith('{')) {
        return evalSubSelection(trimmed, root, extras);
      }
    }
    return evalPath(trimmed, root, extras);
  }
  // Mesh: `$ _response: { … }` - keep JSON body fields and overlay mapped keys.
  // Only when `$` is followed by whitespace (not `$status` / `$.x` / `$->…`).
  if (/^\$\s+\S/.test(trimmed)) {
    const rest = trimmed.replace(/^\$\s+/, '').trim();
    const mapped = rest ? evalSubSelection(rest, root, extras) : {};
    if (root != null && typeof root === 'object' && !Array.isArray(root)) {
      return { ...root, ...mapped };
    }
    return mapped;
  }
  // Connectors literals / single path expressions (not multi-field selections).
  // `$status->match(...)` may contain spaces inside the argument list.
  // Single-line `$.value { a b }` / `$.foo { alias: x }` must still run as a
  // subselection - otherwise aliases like `_odataId: $->get("@odata.id")` are dropped.
  if (
    trimmed.startsWith('$') &&
    !trimmed.includes('\n') &&
    !/^[A-Za-z_][\w]*\s*:/.test(trimmed) &&
    !hasNonEmptyBraceBlock(trimmed)
  ) {
    return evalPath(trimmed, root, extras);
  }
  return evalSubSelection(trimmed, root, extras);
}

/** True when `s` contains `{` … `}` with at least one character between (linear scan). */
function hasNonEmptyBraceBlock(s: string): boolean {
  const open = s.indexOf('{');
  if (open < 0) {
    return false;
  }
  // Use the last `}` so a quoted `"{}"` earlier in the path does not fake an empty block.
  const close = s.lastIndexOf('}');
  return close > open + 1;
}

export function evalPath(path: string, root: any, extras: JSONSelectionExtras): any {
  if (path === '$' || path === '$root') return root;
  if (path === '@') return extras.at;
  if (path === '$status') return extras.status;
  // Bare `$args.x` / `$this.y` (no `->method`) - look up via vars. Method chains like
  // `$args.ids->first` fall through so `first`/`map`/`filter` handlers below still run;
  // their left operand then hits this branch. Ignore `->` inside quoted keys
  // (`$args.input["a->b"]`) so those still resolve via vars.
  if (
    extras.vars &&
    !splitConnectorsMethodCall(path) &&
    /^\$args\b|^\$this\b|^\$env\b|^\$context\b|^\$batch\b|^\$config\b/.test(path)
  ) {
    return evalConnectorsVarExpr(path, extras.vars);
  }
  if (path.startsWith('$response.headers.')) {
    const name = path.slice('$response.headers.'.length).replace(/^['"]|['"]$/g, '');
    const value = extras.responseHeaders?.get(name);
    // Apollo: header vars are always arrays (fetch Headers.get → single joined string).
    return value == null ? undefined : [value];
  }
  // `$("lit")` / `$(123)` / `$($->get("k") ?? "default")` - expression wrapper.
  // Method chains after `$()` (e.g. `…->match`) are handled via split below.
  if (path.startsWith('$(')) {
    const closed = findBalancedParenClose(path, 1);
    if (closed === path.length - 1) {
      return evalConnectorsDollarParen(path.slice(2, closed), root, extras);
    }
  }
  // Method calls: `$status->match(...)`, `$->map(@->match(...))`, `$->entries`,
  // `$->entries->filter(@.key->ne("x"))`. Split on the last `->` at paren-depth 0 so
  // nested `->` inside args (and chained filters) stay intact.
  const methodCall = splitConnectorsMethodCall(path);
  if (methodCall) {
    const left = evalPath(methodCall.left.trim(), root, extras);
    const method = methodCall.method;
    const rawArgs = methodCall.args.trim();
    // All Connectors arrow methods share one registry (see arrow-methods.ts).
    if (hasArrowMethod(method)) {
      const ctx: ArrowMethodContext = {
        root,
        extras,
        evalPath,
        evalAtBoundExpr,
        evalMatchMethod,
        evalGetMethod,
        evalConnectorsLitExpr,
        parseConnectorsLiteralArg,
        splitConnectorsLitItems,
      };
      return applyArrowMethod(method, left, rawArgs, ctx);
    }
  }
  // `@.id` / `@["k"]` - property walk from the method-bound `@` value.
  if (path.startsWith('@.') || path.startsWith('@[')) {
    if (extras.at === undefined) return undefined;
    return evalPath(`$${path.slice(1)}`, extras.at, extras);
  }
  // `$["TLSv1.3"]` / `$.foo["bar"]` - bracket keys (dots / reserved chars in JSON names).
  if (/^\$(\.|\[)/.test(path) || path === '$') {
    let rest = path === '$' || path === '$root' ? '' : path.replace(/^\$\.?/, '');
    if (path.startsWith('$[') || path.startsWith('$["') || path.startsWith("$['")) {
      rest = path.slice(1); // keep leading `[...]`
    }
    let cur: any = root;
    if (!rest) return cur;
    // Normalize `.a["b"]` / `["a"].b` into tokenizeVarPath shape
    const normalized = rest.startsWith('[') ? rest : `.${rest}`;
    for (const segment of tokenizeVarPath(normalized)) {
      if (cur == null) return undefined;
      cur = cur[segment];
    }
    return cur;
  }
  const parts = path.replace(/^\$\.?/, '').split('.');
  // Bare relative paths in object-literal match arms use `objectLitRoot` when set.
  let cur = extras.objectLitRoot !== undefined ? extras.objectLitRoot : root;
  for (const part of parts) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * Evaluate a `->map` / `->filter` argument with `@` bound to `at` and `$` as the
 * enclosing selection root (unchanged). Lit forms `@->{…}` / `@{…}` build from `$`.
 */
function evalAtBoundExpr(expr: string, root: any, at: any, extras: JSONSelectionExtras): any {
  const boundExtras: JSONSelectionExtras = { ...extras, at };
  const trimmed = expr.trim();
  if (trimmed === '@') return at;
  if (trimmed === '$' || trimmed === '$root') return root;
  if (trimmed.startsWith('@->{') || trimmed.startsWith('@->[')) {
    return evalConnectorsLitExpr(trimmed.slice(3), root, boundExtras);
  }
  if (trimmed.startsWith('@{')) {
    return evalConnectorsLitExpr(trimmed.slice(1), root, boundExtras);
  }
  // `@["k"]` / `@['k']` / `@[0]` are property walks on `at`, not LitArray.
  if (/^@\[(\d+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\]/.test(trimmed)) {
    return evalPath(trimmed, root, boundExtras);
  }
  if (trimmed.startsWith('@[')) {
    return evalConnectorsLitExpr(trimmed.slice(1), root, boundExtras);
  }
  // Legacy rewritten nested-map form still accepted as an `@`-bound lit.
  if (trimmed.startsWith('$->{') || trimmed.startsWith('$->[')) {
    return evalConnectorsLitExpr(trimmed.slice(3), root, boundExtras);
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return evalConnectorsLitExpr(trimmed, root, boundExtras);
  }
  return evalPath(trimmed, root, boundExtras);
}

/** Index of the `)` that closes `s[openIdx]` (`(`), or -1. */
export function findBalancedParenClose(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Connectors `$()` body: JSON literal, path/`->` expr, or `a ?? b` / `a ?! b`
 * (`??` / `?!` fallbacks - required before `->match` when `get` may be missing).
 */
function evalConnectorsDollarParen(inner: string, root: any, extras: JSONSelectionExtras): any {
  const trimmed = inner.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // not a JSON literal
  }
  // Top-level `??` / `?!` (`??` coalesces null|undefined; `?!` only undefined).
  const fallback = splitFallbackOperator(trimmed);
  if (fallback) {
    const left = evalPath(fallback.left, root, extras);
    const right = evalConnectorsDollarParen(fallback.right, root, extras);
    return applyFallbackOperator(fallback.op, left, right);
  }
  // LitArray / LitObject with embedded `$args` / paths (e.g. TJSON envelopes).
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return evalConnectorsLitExpr(trimmed, root, extras);
    } catch {
      /* fall through */
    }
  }
  // `@.x` / `@[…]` need the map/filter `extras.at` binding (not returned as text).
  if (
    trimmed.startsWith('$') ||
    trimmed.startsWith('@') ||
    trimmed.includes('->') ||
    /^[A-Za-z_]/.test(trimmed)
  ) {
    return evalPath(trimmed, root, extras);
  }
  // Single-quoted literals are not JSON; still treat `'x'` / `"x"` as string values
  // (e.g. coalescing fallbacks `$($.missing ?? ')')`).
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return parseConnectorsLiteralArg(trimmed);
  }
  return trimmed;
}

/**
 * Evaluate Apollo Connectors LitExpr fragments used inside `$()`:
 * arrays/objects that mix JSON literals with `$args` / path selections / spreads.
 */
function evalConnectorsLitExpr(expr: string, root: any, extras: JSONSelectionExtras): any {
  const trimmed = expr.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    /* continue */
  }
  // Parse containers before path/`->` so `$([$args.ids->size])` does not send
  // the whole array fragment through evalPath (which rejects `size]`).
  if (trimmed.startsWith('[')) {
    return evalConnectorsLitArray(trimmed, root, extras);
  }
  if (trimmed.startsWith('{')) {
    return evalConnectorsLitObject(trimmed, root, extras);
  }
  if (trimmed.startsWith('$(')) {
    const closed = findBalancedParenClose(trimmed, 1);
    if (closed > 0) {
      // Only unwrap `$()` when it is the whole fragment; otherwise keep chains
      // like `$([$args.ids]->size)` for evalPath.
      if (closed === trimmed.length - 1) {
        return evalConnectorsDollarParen(trimmed.slice(2, closed), root, extras);
      }
      return evalPath(trimmed, root, extras);
    }
  }
  if (
    trimmed === '@' ||
    trimmed.startsWith('@') ||
    trimmed.startsWith('$') ||
    trimmed.includes('->')
  ) {
    return evalPath(trimmed, root, extras);
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  return trimmed;
}

function splitConnectorsLitItems(inner: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < inner.length && inner[i] !== q) {
        if (inner[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      items.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = inner.slice(start).trim();
  if (last) items.push(last);
  return items;
}

function evalConnectorsLitArray(expr: string, root: any, extras: JSONSelectionExtras): any[] {
  const inner = expr.trim().slice(1, -1);
  const out: any[] = [];
  for (const item of splitConnectorsLitItems(inner)) {
    if (!item) continue;
    if (item.startsWith('...')) {
      const spread = evalConnectorsLitExpr(item.slice(3).trim(), root, extras);
      if (Array.isArray(spread)) out.push(...spread);
      else if (spread != null) out.push(spread);
      continue;
    }
    out.push(evalConnectorsLitExpr(item, root, extras));
  }
  return out;
}

function evalConnectorsLitObject(
  expr: string,
  root: any,
  extras: JSONSelectionExtras,
): Record<string, any> {
  const inner = expr.trim().slice(1, -1);
  const out: Record<string, any> = {};
  for (const item of splitConnectorsLitItems(inner)) {
    if (!item) continue;
    if (item.startsWith('...')) {
      const spread = evalConnectorsLitExpr(item.slice(3).trim(), root, extras);
      if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
        Object.assign(out, spread);
      }
      continue;
    }
    const colon = findTopLevelColon(item);
    if (colon < 0) continue;
    const rawKey = item.slice(0, colon).trim();
    const rawVal = item.slice(colon + 1).trim();
    let key = rawKey;
    try {
      if (
        (rawKey.startsWith('"') && rawKey.endsWith('"')) ||
        (rawKey.startsWith("'") && rawKey.endsWith("'"))
      ) {
        key = JSON.parse(rawKey.includes("'") ? `"${rawKey.slice(1, -1)}"` : rawKey);
      }
    } catch {
      /* keep key */
    }
    out[key] = evalConnectorsLitExpr(rawVal, root, extras);
  }
  return out;
}

function findTopLevelColon(item: string): number {
  let depth = 0;
  for (let i = 0; i < item.length; i++) {
    const c = item[i];
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < item.length && item[i] !== q) {
        if (item[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ':' && depth === 0) return i;
  }
  return -1;
}

/**
 * Previous non-whitespace char before `path[i]`, or undefined at start.
 */
function previousNonWsChar(path: string, i: number): string | undefined {
  let j = i - 1;
  while (j >= 0 && /\s/.test(path[j]!)) {
    j--;
  }
  return j >= 0 ? path[j] : undefined;
}

/**
 * Single-quoted literals open only after a structural predecessor
 * (`( [ { , :` or `?` from `??` / `?!`). Raw apostrophes inside unquoted
 * tokens like `O'Reilly` must not enter quote mode.
 *
 * Double quotes always delimit: `"` never appears mid unquoted token, so
 * always entering on `"` covers method args, bracket keys, object keys/values,
 * and coalescing fallbacks without more predecessor patches.
 */
function canOpenSingleQuotedLiteral(path: string, i: number): boolean {
  const prev = previousNonWsChar(path, i);
  // `?` / `!` cover coalescing tails (`?? 'x'` / `?! 'x'`).
  return (
    prev === '(' ||
    prev === '[' ||
    prev === '{' ||
    prev === ',' ||
    prev === ':' ||
    prev === '?' ||
    prev === '!'
  );
}

/**
 * Split `left->method` / `left->method(args)` on the last `->` outside parentheses
 * and outside string literals. Tiny quote state machine:
 * - `"` always opens/closes a double-quoted string
 * - `'` opens only via {@link canOpenSingleQuotedLiteral}, then closes on `'`
 * - `\` escapes the next char inside either quote
 */
export function splitConnectorsMethodCall(
  path: string,
): { left: string; method: string; args: string } | null {
  let depth = 0;
  let lastArrow = -1;
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    if (inQuote) {
      if (c === '\\' && i + 1 < path.length) {
        i++;
        continue;
      }
      if (c === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (c === '"') {
      inQuote = '"';
      continue;
    }
    if (c === "'" && canOpenSingleQuotedLiteral(path, i)) {
      inQuote = "'";
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === '-' && path[i + 1] === '>') {
      lastArrow = i;
    }
  }
  if (lastArrow < 0) return null;
  const after = path.slice(lastArrow + 2);
  const nameMatch = after.match(/^([A-Za-z_][\w]*)/);
  if (!nameMatch) return null;
  const method = nameMatch[1];
  const rest = after.slice(method.length);
  if (rest === '') {
    return { left: path.slice(0, lastArrow), method, args: '' };
  }
  if (rest.startsWith('(') && rest.endsWith(')')) {
    return { left: path.slice(0, lastArrow), method, args: rest.slice(1, -1) };
  }
  return null;
}

/**
 * Federation Connectors `$->get("key")` / `$args->get("special-key")` / `arr->get(0)`.
 * Preferred over `$["key"]` which Apollo Router's selection parser rejects with Eof.
 */
export function evalGetMethod(left: any, rawArgs: string): any {
  if (left == null) return undefined;
  return left[parseConnectorsLiteralArg(rawArgs) as any];
}

/** Parse a Connectors method arg literal (`"x"`, `'x'`, `0`, `true`) or raw string. */
export function parseConnectorsLiteralArg(rawArgs: string): any {
  const trimmed = rawArgs.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const quoted = trimmed.match(/^["'](.*)["']$/);
    if (quoted) return quoted[1];
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (trimmed === 'null') return null;
    return trimmed;
  }
}

/**
 * Federation Connectors `$x->match([key, value], …, [@, default])`.
 * Values may be nested exprs (e.g. `$.petType->match(...)`) for discriminator defaults.
 */
export function evalMatchMethod(
  left: any,
  rawArgs: string,
  root: any = {},
  extras: JSONSelectionExtras = {},
  vars?: JSONSelectionVars,
): any {
  // Split top-level `[...]` groups (ignore brackets inside nested match args
  // and inside quoted string keys such as `"[pending"`).
  const groups: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < rawArgs.length) {
        if (rawArgs[i] === '\\') {
          i += 2;
          continue;
        }
        if (rawArgs[i] === quote) break;
        i++;
      }
      continue;
    }
    if (ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0 && start >= 0) {
        groups.push(rawArgs.slice(start, i + 1));
        start = -1;
      }
    }
  }
  let fallback: any;
  for (const group of groups) {
    const inner = group.slice(1, -1).trim();
    const comma = findTopLevelComma(inner);
    // [@, value] default arm only for bare `@` (`[@, @]` passes through left).
    // `@.path` / `@[…]` are normal match keys against the map/filter element.
    const keyRaw = comma >= 0 ? inner.slice(0, comma).trim() : inner.trim();
    if (keyRaw === '@') {
      const valueRaw = comma >= 0 ? inner.slice(comma + 1).trim() : 'null';
      // Missing left: omit for passthrough `@` and operand object projections
      // (`{ id }`). Constant object defaults (`{ label: $("fallback") }`) and
      // scalar defaults still evaluate.
      if (left === undefined) {
        if (valueRaw === '@') {
          fallback = undefined;
          continue;
        }
        if (valueRaw.startsWith('{') && !isConstantObjectMatchDefault(valueRaw)) {
          fallback = undefined;
          continue;
        }
        fallback = parseMatchValue(valueRaw, root, extras, vars);
        continue;
      }
      if (valueRaw === '@') {
        fallback = left;
        continue;
      }
      // Object-literal arms against an object left (e.g. remapped nested input
      // `settings->match([null, null], [@, { "postal-code": postal_code }])`)
      // project bare fields from `left`, while `$` / `$.…` keep the enclosing
      // selection root (same dual-binding as `->map`). Scalar discriminators
      // (abstract-type / status) keep projecting entirely from `root`.
      if (valueRaw.startsWith('{') && left !== null && typeof left === 'object') {
        fallback = parseMatchValue(valueRaw, root, { ...extras, objectLitRoot: left }, vars);
      } else {
        fallback = parseMatchValue(valueRaw, root, extras, vars);
      }
      continue;
    }
    if (comma < 0) continue;
    const key = parseMatchValue(keyRaw, root, extras, vars);
    const value = parseMatchValue(inner.slice(comma + 1).trim(), root, extras, vars);
    if (matchArmKeyEquals(key, left)) {
      return value;
    }
  }
  return fallback;
}

/**
 * True when an object-literal match default only uses `$("…")` / literals (no
 * bare field paths). Missing-left omission applies to operand projections only.
 */
function isConstantObjectMatchDefault(valueRaw: string): boolean {
  if (!valueRaw.startsWith('{') || !valueRaw.endsWith('}')) {
    return false;
  }
  let scrubbed = valueRaw.slice(1, -1);
  scrubbed = scrubbed.replace(/\$\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*\)/g, ' ');
  // Quoted field shorthands (`"id"`) are operand projections (tokenizer reads
  // them as field names). Mark before scrubbing string literals / keys.
  scrubbed = scrubbed.replace(
    /(^|[,{]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')(?!\s*:)/g,
    '$1__FIELD__',
  );
  scrubbed = scrubbed.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  scrubbed = scrubbed.replace(/\b(?:true|false|null)\b/g, ' ');
  scrubbed = scrubbed.replace(/\b\d+(?:\.\d+)?\b/g, ' ');
  // Enclosing-root paths (`$.name` / `$["x"]`) are safe when left is missing.
  scrubbed = scrubbed.replace(/\$\.[A-Za-z_][\w.]*/g, ' ');
  scrubbed = scrubbed.replace(/\$\[[^\]]+\]/g, ' ');
  // Drop `key:` labels; leftover idents are bare field refs (operand projections).
  scrubbed = scrubbed.replace(/[A-Za-z_][\w]*\s*:/g, ' ');
  return !/[A-Za-z_$]/.test(scrubbed);
}

/**
 * Match-arm key equality. Do **not** use `String(null) === "null"`: a present
 * discriminator whose value is the string `"null"` must not hit the JSON-null arm
 * (Architecture Finding on abstract oneOf spreads).
 */
function matchArmKeyEquals(key: unknown, left: unknown): boolean {
  if (Object.is(key, left) || key === left) {
    return true;
  }
  if (key == null || left == null) {
    return false;
  }
  return String(key) === String(left);
}

function findTopLevelComma(inner: string): number {
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < inner.length) {
        if (inner[i] === '\\') {
          i += 2;
          continue;
        }
        if (inner[i] === quote) break;
        i++;
      }
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) return i;
  }
  return -1;
}

/**
 * Split `$.detail { id: raw }` / `$args.input { terms: … }` into path + object
 * subselection. Returns null when there is no trailing `{…}` on a path.
 */
function splitPathAndObjectSubselection(raw: string): { path: string; sub: string } | null {
  let depth = 0;
  let braceAt = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < raw.length) {
        if (raw[i] === '\\') {
          i += 2;
          continue;
        }
        if (raw[i] === quote) break;
        i++;
      }
      continue;
    }
    if (ch === '(' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth--;
      continue;
    }
    if (ch === '{' && depth === 0) {
      braceAt = i;
      break;
    }
  }
  if (braceAt <= 0) return null;
  const path = raw.slice(0, braceAt).trim();
  const rest = raw.slice(braceAt).trim();
  if (!path || !rest.startsWith('{') || !rest.endsWith('}')) return null;
  if (!/^[@$A-Za-z_]/.test(path)) return null;
  // Object-valued getters (`$->get("detail-key")`) may carry a NamedSelection.
  // List/map/filter/slice/match chains keep trailing `{…}` out of this path
  // (those use `->map(@->{…})` instead).
  if (!isObjectValuedPathBeforeSubselection(path)) return null;
  return { path, sub: rest.slice(1, -1).trim() };
}

/** Plain paths or `$…->get(…)` only (no map/filter/slice/match). */
function isObjectValuedPathBeforeSubselection(path: string): boolean {
  if (!path.includes('->')) {
    return true;
  }
  const withoutGets = path.replace(
    /->get\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\d+)\s*\)/g,
    '',
  );
  return !withoutGets.includes('->');
}

function rewriteObjectLitStringDefaults(inner: string): string {
  return inner.replace(
    /:(\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g,
    (_m, sp: string, lit: string) => `:${sp}$(${lit})`,
  );
}

function parseMatchValue(
  raw: string,
  root: any = {},
  extras: JSONSelectionExtras = {},
  vars?: JSONSelectionVars,
): any {
  if (raw === '@') return undefined;
  // Abstract-type branch objects: `{ __typename: "Electronics", warranty }`
  // Rewrite string literals to `$("…")` so selection eval can resolve them.
  if (raw.startsWith('{') && raw.endsWith('}')) {
    const inner = raw.slice(1, -1).trim();
    return evalSubSelection(rewriteObjectLitStringDefaults(inner), root, extras);
  }
  // Path with trailing NamedSelection (`$.detail { id: raw }`, `$args.input { … }`).
  // Must run before bare `$args` / `evalPath`, which would drop the subselection.
  const pathSub = splitPathAndObjectSubselection(raw);
  if (pathSub) {
    let value: any;
    if (
      vars &&
      /^\$args\b|^\$this\b|^\$env\b|^\$context\b|^\$batch\b|^\$config\b/.test(pathSub.path)
    ) {
      value = evalConnectorsVarExpr(pathSub.path, vars);
    } else {
      value = evalPath(pathSub.path, root, extras);
    }
    if (value == null) {
      return value;
    }
    return evalSubSelection(rewriteObjectLitStringDefaults(pathSub.sub), value, {
      ...extras,
      objectLitRoot: undefined,
      at: undefined,
    });
  }
  // Path/arg templates: `$args.x` / `$this.y` need the Connectors var map, not the
  // selection root (which is often `{}` for request-path matches).
  if (vars && /^\$args\b|^\$this\b|^\$env\b|^\$context\b|^\$batch\b|^\$config\b/.test(raw)) {
    return evalConnectorsVarExpr(raw, vars);
  }
  // `@.path` / `@[…]` resolve against map/filter `extras.at` (legacy rewrite used `$.`).
  if (raw.startsWith('@') || raw.startsWith('$') || raw.includes('->')) {
    return evalPath(raw, root, extras);
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw.replace(/^["']|["']$/g, '');
  }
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

function evalSubSelection(selection: string, root: any, extras: JSONSelectionExtras): any {
  if (Array.isArray(root)) {
    // Index walk + own length so Proxies that project parent `map`/`length`
    // fields (e.g. stitch `$batch`) do not break whole-array sub-selections.
    const n = arrayLikeLength(root) ?? 0;
    const out: any[] = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = evalSubSelection(selection, root[i], extras);
    }
    return out;
  }
  const tokens = tokenizeSelection(selection);
  // Apollo: a lone path root like `$.products { id }` is the field value itself,
  // not `{ "$.products": [...] }`. Explicit aliases (`products: $.products { id }`) wrap.
  if (
    tokens.length === 1 &&
    tokens[0].source.startsWith('$') &&
    tokens[0].alias === tokens[0].source
  ) {
    const source =
      tokens[0].source === '$' || tokens[0].source === '$root'
        ? root
        : evalPath(tokens[0].source, root, extras);
    if (tokens[0].sub) {
      // Lone `$.child { id }` walks into `child`; clear objectLitRoot so bare
      // fields resolve against that child (aliased nests already clear it).
      return source == null
        ? null
        : evalSubSelection(tokens[0].sub, source, { ...extras, objectLitRoot: undefined });
    }
    return source;
  }
  const result: Record<string, any> = {};
  for (const token of tokens) {
    if (token.spread) {
      const spreadValue = evalPath(token.source, root, extras);
      if (spreadValue && typeof spreadValue === 'object' && !Array.isArray(spreadValue)) {
        Object.assign(result, spreadValue);
      }
      continue;
    }
    if (token.sub) {
      const source = token.source === '$' ? root : evalPath(token.source, root, extras);
      // Missing / null parent: omit the key (not `{ leaf: null }` from recursing).
      // GraphQL default resolvers still yield null for the field; omitting keeps
      // structural union resolveType from seeing phantom keys (#10198).
      if (source == null) {
        continue;
      }
      // Nested braces walk the child object; drop objectLitRoot so child fields
      // resolve against `source` (not the match-arm left).
      result[token.alias] = evalSubSelection(token.sub, source, {
        ...extras,
        objectLitRoot: undefined,
      });
    } else {
      const value = evalPath(token.source, root, extras);
      // Omit undefined leaves so merged oneOf selections do not stamp every
      // member field onto every payload (breaks shape-based resolveType).
      if (value !== undefined) {
        result[token.alias] = value;
      }
    }
  }
  return result;
}

function readSelectionIdent(s: string, start: number): { value: string; end: number } {
  let i = start;
  if (s[i] === '"' || s[i] === "'") {
    const quote = s[i];
    i++;
    let value = '';
    while (i < s.length && s[i] !== quote) {
      if (s[i] === '\\' && i + 1 < s.length) {
        value += s[i + 1];
        i += 2;
        continue;
      }
      value += s[i];
      i++;
    }
    if (s[i] === quote) i++;
    return { value, end: i };
  }
  // `$status->match([200, "User"], …)`, `$["patent-id"]`, `$.foo["bar"]->match(...)`,
  // `$("literal")` / `$($->get("k") ?? "default")->match(...)` (balanced `$()` + chains).
  if (s[i] === '$') {
    i++;
    // `$()` - balanced (nested get/match / `??` inside).
    if (s[i] === '(') {
      const close = findBalancedParenClose(s, i);
      if (close < 0) {
        return { value: s.slice(start), end: s.length };
      }
      i = close + 1;
    } else {
      // Don't consume the `-` of `->` into the path segment.
      while (i < s.length && /[A-Za-z0-9_.]/.test(s[i])) i++;
      // Bracket accessors: `["key"]` / `['key']` / `[0]`
      while (s[i] === '[') {
        i++;
        if (s[i] === '"' || s[i] === "'") {
          const quote = s[i++];
          while (i < s.length && s[i] !== quote) {
            if (s[i] === '\\' && i + 1 < s.length) i += 2;
            else i++;
          }
          if (s[i] === quote) i++;
        } else {
          while (i < s.length && s[i] !== ']') i++;
        }
        if (s[i] === ']') i++;
        while (i < s.length && /[A-Za-z0-9_.]/.test(s[i])) i++;
      }
    }
    while (s.slice(i, i + 2) === '->') {
      i += 2;
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i++;
      if (s[i] === '(') {
        const close = findBalancedParenClose(s, i);
        if (close < 0) {
          i = s.length;
          break;
        }
        i = close + 1;
      }
    }
    return { value: s.slice(start, i), end: i };
  }
  // Plain field / path, optionally with `->method(...)` (e.g. `test->match([0, "_0"], …)`).
  while (i < s.length && /[A-Za-z0-9_$.]/.test(s[i])) i++;
  while (s.slice(i, i + 2) === '->') {
    i += 2;
    while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i++;
    if (s[i] === '(') {
      let depth = 0;
      for (; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
    }
  }
  return { value: s.slice(start, i), end: i };
}

type SelectionToken = { alias: string; source: string; sub?: string; spread?: boolean };

function tokenizeSelection(selection: string): SelectionToken[] {
  const tokens: SelectionToken[] = [];
  let i = 0;
  const s = selection.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    const start = i;
    // Abstract-type spread: `... $_type->match([...])` merges into the parent object.
    if (s.slice(i, i + 3) === '...') {
      i += 3;
      while (i < s.length && /\s/.test(s[i])) i++;
      const readSpread = readSelectionIdent(s, i);
      if (!readSpread.value) {
        i = Math.max(i, start + 1);
        continue;
      }
      i = readSpread.end;
      tokens.push({ alias: '', source: readSpread.value, spread: true });
      continue;
    }
    // alias or field
    let read = readSelectionIdent(s, i);
    if (!read.value) {
      // Avoid infinite loops on unexpected characters
      i++;
      continue;
    }
    const name = read.value;
    i = read.end;
    while (i < s.length && /\s/.test(s[i])) i++;
    let alias = name;
    let source = name;
    if (s[i] === ':') {
      i++;
      while (i < s.length && /\s/.test(s[i])) i++;
      // Apollo entity-ref / object literal: `supplier: { id: supplierId }` -
      // fields are relative to the *parent* root, not `$.supplier`.
      if (s[i] === '{') {
        source = '$';
        alias = name;
      } else {
        read = readSelectionIdent(s, i);
        source = read.value;
        i = read.end;
        alias = name;
        while (i < s.length && /\s/.test(s[i])) i++;
      }
    }
    let sub: string | undefined;
    if (s[i] === '{') {
      let depth = 0;
      const subStart = i + 1;
      for (; i < s.length; i++) {
        if (s[i] === '{') depth++;
        else if (s[i] === '}') {
          depth--;
          if (depth === 0) {
            sub = s.slice(subStart, i).trim();
            i++;
            break;
          }
        }
      }
      if (!source) source = alias;
    }
    if (i === start) {
      i++;
      continue;
    }
    tokens.push({ alias, source: source || alias, sub });
  }
  return tokens;
}
