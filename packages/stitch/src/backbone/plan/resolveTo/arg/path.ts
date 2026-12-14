export type ResolveToArgPrimitive = string | number | boolean | null;

export type ResolveToArgValue =
  ResolveToArgPrimitive | ResolveToArgValue[] | { [key: string]: ResolveToArgValue };

/** Nested or flat `@resolveTo` arg maps (classic deeplySetArgs shape + literal leaves). */
export type ResolveToArgMap = { [key: string]: ResolveToArgValue };

/**
 * Resolver-data namespaces the Mesh string interpolator evaluates for
 * first-class `@resolveTo` nodes.
 */
export const RESOLVE_TO_INTERPOLATION_ROOTS = new Set([
  'root',
  'args',
  'context',
  'env',
  'info',
  'request',
]);

export const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;

/**
 * Map Connectors-style `$` aliases onto Mesh resolver-data roots:
 * `$args`/`$env`/`$context`/`$request` drop the `$`; `$this` becomes `root`.
 */
export function normalizeInterpolationAliasKey(key: string): string {
  if (/^\$this(?:[.#|[\]]|$)/.test(key)) {
    return 'root' + key.slice('$this'.length);
  }
  if (/^\$(?:args|env|context|request)(?:[.#|[\]]|$)/.test(key)) {
    return key.slice(1);
  }
  return key;
}

/**
 * Parse a `@resolveTo` destination argument path into segments.
 * Supports dotted (`input.id`, `input.ids.0`) and bracketed (`input.ids[0]`,
 * `ids[0]`, `filters[0].id`, `input['a.b']`, `input[id]`) forms.
 * Returns `null` when the top-level GraphQL argument name or bracket syntax is invalid.
 */
export function parseResolveToArgPath(path: string): string[] | null {
  if (!path) {
    return null;
  }
  const parts: string[] = [];
  let i = 0;

  // Top-level segment must be a valid GraphQL Name (up to `.` or `[`).
  while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
    i++;
  }
  const head = path.slice(0, i);
  if (!GRAPHQL_NAME_RE.test(head)) {
    return null;
  }
  parts.push(head);

  while (i < path.length) {
    const ch = path[i]!;
    if (ch === '.') {
      i++;
      const start = i;
      while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
        i++;
      }
      if (i === start) {
        return null;
      }
      parts.push(path.slice(start, i));
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= path.length) {
        return null;
      }
      const quote = path[i]!;
      if (quote === "'" || quote === '"') {
        let key = '';
        let j = i + 1;
        let closed = false;
        for (; j < path.length; j++) {
          const c = path[j]!;
          if (c === '\\' && j + 1 < path.length) {
            key += path[++j]!;
          } else if (c === quote && path[j + 1] === ']') {
            closed = true;
            break;
          } else {
            key += c;
          }
        }
        if (!closed || !key.length) {
          return null;
        }
        parts.push(key);
        i = j + 2;
        continue;
      }
      if (quote === '`') {
        return null;
      }
      const end = path.indexOf(']', i);
      if (end < 0) {
        return null;
      }
      const seg = path.slice(i, end);
      if (!seg.length || /[[\]'"`.]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      i = end + 1;
      continue;
    }
    return null;
  }

  return parts.length > 0 ? parts : null;
}

/**
 * Normalize bracket and dotted accesses on a resolver-data root (`root[id]`,
 * `root['id']`, `args['x']`, `args["x"]`, `args['filter'].ids[0]`) into dotted
 * form (`root.id`, `args.x`, `args.filter.ids.0`).
 * Validates the complete property path before any `#` pointer or `|` modifier
 * suffix. Returns `null` when bracket or dot syntax is malformed or uses
 * backticks (unsupported by lodash.get).
 */
export function normalizePrefixedBrackets(key: string, prefix: 'root' | 'args'): string | null {
  const normalizedKey =
    prefix === 'args' || prefix === 'root' ? normalizeInterpolationAliasKey(key) : key;
  if (normalizedKey === prefix || !normalizedKey.startsWith(prefix)) {
    return normalizedKey;
  }
  const rest = normalizedKey.slice(prefix.length);
  if (rest.startsWith('#') || rest.startsWith('|')) {
    return normalizedKey;
  }
  if (!rest.startsWith('[') && !rest.startsWith('.')) {
    return null;
  }
  const parts: string[] = [];
  let i = 0;
  let suffix = '';
  while (i < rest.length) {
    const ch = rest[i]!;
    if (ch === '#' || ch === '|') {
      suffix = rest.slice(i);
      break;
    }
    if (ch === '.') {
      i++;
      const start = i;
      while (
        i < rest.length &&
        rest[i] !== '.' &&
        rest[i] !== '[' &&
        rest[i] !== ']' &&
        rest[i] !== '#' &&
        rest[i] !== '|'
      ) {
        i++;
      }
      if (i === start) {
        return null;
      }
      const seg = rest.slice(start, i);
      if (/['"`]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= rest.length) {
        return null;
      }
      const quote = rest[i]!;
      if (quote === '`') {
        return null;
      }
      if (quote === "'" || quote === '"') {
        let seg = '';
        let j = i + 1;
        let closed = false;
        for (; j < rest.length; j++) {
          const c = rest[j]!;
          if (c === '\\' && j + 1 < rest.length) {
            seg += rest[++j]!;
          } else if (c === quote && rest[j + 1] === ']') {
            closed = true;
            break;
          } else {
            seg += c;
          }
        }
        if (!closed || !seg.length) {
          return null;
        }
        parts.push(seg);
        i = j + 2;
        continue;
      }
      const end = rest.indexOf(']', i);
      if (end < 0) {
        return null;
      }
      const seg = rest.slice(i, end);
      if (!seg.length || /['"`[.#|]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      i = end + 1;
      continue;
    }
    return null;
  }
  if (!parts.length) {
    return `${prefix}${suffix}`;
  }
  return `${prefix}.${parts.join('.')}${suffix}`;
}
