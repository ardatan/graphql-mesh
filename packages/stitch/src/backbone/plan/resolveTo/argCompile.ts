import { isDangerousObjectKey } from '@graphql-tools/utils';
import { isPlainObject } from './argFlatten.js';
import {
  GRAPHQL_NAME_RE,
  normalizeInterpolationAliasKey,
  parseResolveToArgPath,
  type ResolveToArgMap,
  type ResolveToArgValue,
} from './argPath.js';

const PURE_PLACEHOLDER_RE = /^\s*\{([^{}]+)\}\s*$/;

/**
 * Plan-time compile of a classic object `sourceArgs` / `additionalArgs` map into
 * a JSONSelection string so execute + dependency inference share the string path.
 *
 * Returns `undefined` when any leaf cannot be translated safely (arrays, mixed
 * interpolator text, modifiers, defaults, JSON pointers, `{info…}`, or
 * array-index destination paths). Callers keep those maps on the classic
 * `stringInterpolator` / `sourceArgTemplates` path.
 */
export function tryObjectArgsToJsonSelection(
  sourceArgs: ResolveToArgMap | undefined,
): string | undefined {
  if (sourceArgs == null || typeof sourceArgs !== 'object' || Array.isArray(sourceArgs)) {
    return undefined;
  }
  if (Object.keys(sourceArgs).length === 0) {
    return undefined;
  }
  const nested = nestObjectArgMapWithoutArrays(sourceArgs);
  if (!nested) {
    return undefined;
  }
  const body = translateArgValueToJsonSelection(nested);
  return body == null ? undefined : body;
}

/** Expand flat destination keys into a nested object tree; reject array paths. */
function nestObjectArgMapWithoutArrays(
  sourceArgs: ResolveToArgMap,
): Record<string, ResolveToArgValue> | undefined {
  const needsExpand = Object.keys(sourceArgs).some(
    k => String(k).includes('.') || String(k).includes('['),
  );
  if (!needsExpand) {
    if (argValueContainsArray(sourceArgs)) {
      return undefined;
    }
    return sourceArgs;
  }
  const out: Record<string, any> = Object.create(null);
  for (const [path, value] of Object.entries(sourceArgs)) {
    if (argValueContainsArray(value)) {
      return undefined;
    }
    const parts = parseResolveToArgPath(path);
    if (!parts?.length) {
      return undefined;
    }
    if (parts.some(p => /^(?:0|[1-9]\d*)$/.test(p))) {
      // Integer segments become arrays under deepSet — JSONSelection cannot
      // express literal arg arrays byte-identically today.
      return undefined;
    }
    let cur: Record<string, any> = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      if (isDangerousObjectKey(seg)) {
        return undefined;
      }
      const next = cur[seg];
      if (next == null || typeof next !== 'object' || Array.isArray(next)) {
        cur[seg] = Object.create(null);
      }
      cur = cur[seg];
    }
    const last = parts[parts.length - 1]!;
    if (isDangerousObjectKey(last)) {
      return undefined;
    }
    cur[last] = value;
  }
  return out;
}

function argValueContainsArray(value: ResolveToArgValue): boolean {
  if (Array.isArray(value)) {
    return true;
  }
  if (value != null && typeof value === 'object') {
    return Object.values(value).some(v => argValueContainsArray(v as ResolveToArgValue));
  }
  return false;
}

function translateArgValueToJsonSelection(value: ResolveToArgValue): string | undefined {
  if (typeof value === 'string') {
    return translateStringLeafToJsonSelection(value);
  }
  // Named JSONSelection entries do not evaluate scalar literals (null / bool /
  // number / quoted strings) the way the classic interpolator preserves them.
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return undefined;
  }
  if (Array.isArray(value)) {
    return undefined;
  }
  if (isPlainObject(value)) {
    const entries: string[] = [];
    for (const [key, child] of Object.entries(value)) {
      if (!GRAPHQL_NAME_RE.test(key) && !/^[^\s{}:]+$/.test(key)) {
        return undefined;
      }
      const translated = translateArgValueToJsonSelection(child as ResolveToArgValue);
      if (translated == null) {
        return undefined;
      }
      const keyTok = GRAPHQL_NAME_RE.test(key) ? key : JSON.stringify(key);
      entries.push(`${keyTok}: ${translated}`);
    }
    return `{ ${entries.join(' ')} }`;
  }
  return undefined;
}

/**
 * Pure `{root.id}` / `{$args.x}` → `$this.id` / `$args.x`. Mixed interpolator
 * text, plain literals, modifiers, defaults, pointers, and `{info…}` stay on
 * the classic path (JSONSelection named entries do not keep literal scalars).
 */
function translateStringLeafToJsonSelection(value: string): string | undefined {
  const pure = PURE_PLACEHOLDER_RE.exec(value);
  if (!pure) {
    return undefined;
  }
  const inner = pure[1]!.trim();
  if (!inner || /[|:#]/.test(inner)) {
    // Modifiers, defaults, or JSON pointers — keep classic interpolator path.
    return undefined;
  }
  const alias = normalizeInterpolationAliasKey(inner);
  const root = alias.split(/[.[\]]/, 1)[0] ?? '';
  if (root === 'info') {
    return undefined;
  }
  if (root !== 'root' && root !== 'args' && root !== 'context' && root !== 'env') {
    return undefined;
  }
  const jsonRoot =
    root === 'root'
      ? '$this'
      : root === 'args'
        ? '$args'
        : root === 'context'
          ? '$context'
          : '$env';
  if (alias === root) {
    return jsonRoot;
  }
  const rest = alias.slice(root.length);
  // rest is `.path`, `[n]`, `['k']`, `["k"]`, or combinations — already interpolator form.
  // Convert unquoted `[ident]` to `.ident` when ident is a GraphQL name; keep [n] / ["k"].
  const path = rewriteInterpolatorPathSuffix(rest);
  return path == null ? undefined : `${jsonRoot}${path}`;
}

/** `.a[0]['b.c'][id]` → `.a[0]["b.c"].id` (JSONSelection-friendly). */
function rewriteInterpolatorPathSuffix(rest: string): string | undefined {
  if (!rest) {
    return '';
  }
  let out = '';
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i]!;
    if (ch === '.') {
      const m = /^\.([A-Za-z_][\w]*)/.exec(rest.slice(i));
      if (!m) {
        return undefined;
      }
      out += `.${m[1]!}`;
      i += m[0].length;
      continue;
    }
    if (ch === '[') {
      const quote = rest[i + 1];
      if (quote === '"' || quote === "'") {
        let j = i + 2;
        let key = '';
        let escape = false;
        while (j < rest.length) {
          const c = rest[j]!;
          if (escape) {
            key += c;
            escape = false;
            j++;
            continue;
          }
          if (c === '\\') {
            escape = true;
            j++;
            continue;
          }
          if (c === quote && rest[j + 1] === ']') {
            // Simple GraphQL names become dotted path so argsFromParent /
            // parentPaths scanners recognize `$this.id` (not only `$this["id"]`).
            out += GRAPHQL_NAME_RE.test(key)
              ? `.${key}`
              : `["${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
            i = j + 2;
            break;
          }
          key += c;
          j++;
        }
        if (j >= rest.length) {
          return undefined;
        }
        continue;
      }
      const unquoted = /^\[([A-Za-z_][\w]*|0|[1-9]\d*)\]/.exec(rest.slice(i));
      if (!unquoted) {
        return undefined;
      }
      const seg = unquoted[1]!;
      if (/^(?:0|[1-9]\d*)$/.test(seg)) {
        out += `[${seg}]`;
      } else {
        out += `.${seg}`;
      }
      i += unquoted[0].length;
      continue;
    }
    return undefined;
  }
  return out;
}
