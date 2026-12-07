import { getInterpolationKeys, stringInterpolator } from '@graphql-mesh/string-interpolation';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import type { ResolveToPlanConfig } from './config.js';
import {
  isResolveToJsonSourceArgs,
  joinKeyFieldFromBatchSourceArgs,
  resolveToJsonSourceArgsUsesBatch,
  resolveToJsonSourceArgsUsesThis,
  validateResolveToJsonSourceArgsMix,
} from './jsonSelection.js';

export type ResolveToArgPrimitive = string | number | boolean | null;

export type ResolveToArgValue =
  ResolveToArgPrimitive | ResolveToArgValue[] | { [key: string]: ResolveToArgValue };

/** Nested or flat `@resolveTo` arg maps (classic deeplySetArgs shape + literal leaves). */
export type ResolveToArgMap = { [key: string]: ResolveToArgValue };

/**
 * Resolver-data namespaces the Mesh string interpolator evaluates for
 * first-class `@resolveTo` hops.
 */
export const RESOLVE_TO_INTERPOLATION_ROOTS = new Set([
  'root',
  'args',
  'context',
  'env',
  'info',
  'request',
]);

const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;
const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info, request';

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Flatten nested plain-object `@resolveTo` arg maps to dotted destinations
 * (`{ input: { id: '{root.id}', days: 1 } }` -> `{ 'input.id': '{root.id}', 'input.days': 1 }`).
 * Preserves strings, numbers, booleans, null, arrays, and explicit empty objects `{}`.
 */
export function flattenSourceArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  prefix = '',
): Record<string, ResolveToArgValue> {
  const out: Record<string, ResolveToArgValue> = {};
  if (!sourceArgs) {
    return out;
  }
  for (const [key, value] of Object.entries(sourceArgs)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null ||
      Array.isArray(value)
    ) {
      out[path] = value;
      continue;
    }
    if (isPlainObject(value)) {
      const nested = flattenSourceArgTemplates(value as ResolveToArgMap, path);
      if (Object.keys(nested).length > 0) {
        Object.assign(out, nested);
      } else {
        out[path] = {};
      }
    }
  }
  return out;
}

/**
 * BatchFetch merges `sourceArgs` + `additionalArgs` into leaf templates.
 * Flatten each map first so nested leaves under the same top-level key compose
 * (`filter.country` from sourceArgs + `filter.language` from additionalArgs).
 * Exact leaf collisions: `additionalArgs` wins (spread order).
 */
export function mergeFlattenedResolveToArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  additionalArgs: ResolveToArgMap | undefined,
): Record<string, ResolveToArgValue> {
  return {
    ...flattenSourceArgTemplates(sourceArgs),
    ...flattenSourceArgTemplates(additionalArgs),
  };
}

/** Recursively collect every string leaf inside a `ResolveToArgValue` or template map. */
export function collectResolveToArgStrings(
  value: ResolveToArgValue | Record<string, ResolveToArgValue> | undefined,
  out: string[] = [],
): string[] {
  if (value == null) {
    return out;
  }
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectResolveToArgStrings(item, out);
    }
    return out;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) {
      collectResolveToArgStrings(v, out);
    }
  }
  return out;
}

/** True when any string leaf in `templates` references `{args…}` interpolation keys. */
export function templatesNeedFieldArgs(
  templates: Record<string, ResolveToArgValue> | undefined,
): boolean {
  if (!templates) {
    return false;
  }
  for (const expr of collectResolveToArgStrings(templates)) {
    for (const key of getInterpolationKeys(expr)) {
      const normalized = normalizeInterpolationAliasKey(key);
      if (
        normalized === 'args' ||
        normalized.startsWith('args.') ||
        normalized.startsWith('args[') ||
        normalized.startsWith('args#')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Evaluate a `@resolveTo` arg value at execute time: interpolate string leaves,
 * preserve number / boolean / null literals, and recurse arrays and objects.
 */
export function evaluateResolveToArgValue(
  value: ResolveToArgValue,
  resolverData: Record<string, any>,
): any {
  if (typeof value === 'string') {
    return stringInterpolator.parse(value, resolverData);
  }
  if (value == null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => evaluateResolveToArgValue(item, resolverData));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      out[k] = evaluateResolveToArgValue(v, resolverData);
    }
    return out;
  }
  return value;
}

function validateInterpolationInString(
  expr: string,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: string[],
): void {
  for (const key of getInterpolationKeys(expr)) {
    const normalized = normalizeInterpolationAliasKey(key);
    const root = normalized.split(/[.#|[\]]/, 1)[0] ?? '';
    if (!RESOLVE_TO_INTERPOLATION_ROOTS.has(root)) {
      errors.push(
        `@resolveTo on ${locationLabel} uses unsupported interpolation root "${root}" in ${argField}.${fullPath} (allowed roots: ${ALLOWED_ROOTS_LABEL})`,
      );
      continue;
    }
    if (root === 'root' && normalizePrefixedBrackets(key, 'root') == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has malformed root bracket expression "{${key}}" in ${argField}.${fullPath}`,
      );
    } else if (root === 'args' && normalizePrefixedBrackets(key, 'args') == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has malformed args bracket expression "{${key}}" in ${argField}.${fullPath}`,
      );
    }
  }
}

function validateArgValue(
  value: unknown,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: string[],
): void {
  if (typeof value === 'string') {
    validateInterpolationInString(value, locationLabel, argField, fullPath, errors);
    return;
  }
  if (typeof value === 'boolean' || value === null) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(
        `@resolveTo on ${locationLabel} has non-finite numeric value in ${argField}.${fullPath}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      validateArgValue(value[i], locationLabel, argField, `${fullPath}[${i}]`, errors);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fullPath}.${k}`;
      if (parseResolveToArgPath(nextPath) == null) {
        errors.push(
          `@resolveTo on ${locationLabel} has invalid argument path "${nextPath}" in ${argField}`,
        );
        continue;
      }
      validateArgValue(v, locationLabel, argField, nextPath, errors);
    }
    return;
  }
  errors.push(
    `@resolveTo on ${locationLabel} has unsupported value type "${typeof value}" in ${argField}.${fullPath}`,
  );
}

function validateArgMap(
  argMap: ResolveToArgMap | undefined,
  locationLabel: string,
  argField: 'sourceArgs' | 'additionalArgs',
  errors: string[],
): void {
  if (!argMap) {
    return;
  }
  for (const [argName, value] of Object.entries(argMap)) {
    if (parseResolveToArgPath(argName) == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has invalid argument path "${argName}" in ${argField}`,
      );
      continue;
    }
    validateArgValue(value, locationLabel, argField, argName, errors);
  }
}

/**
 * Validate a `@resolveTo` config shape for backbone Fetch / BatchFetch planning.
 * Returns human-readable diagnostic messages (empty array when valid).
 */
export function validateResolveToConfig(
  resolveTo: ResolveToPlanConfig,
  locationLabel: string,
): string[] {
  const errors: string[] = [];
  const hasKeyField = Boolean(resolveTo.keyField);
  const hasKeysArg = Boolean(resolveTo.keysArg);
  const hasValueKeyField = Boolean(resolveTo.valueKeyField);
  const sourceArgsJsonBatch =
    isResolveToJsonSourceArgs(resolveTo.sourceArgs) &&
    resolveToJsonSourceArgsUsesBatch(resolveTo.sourceArgs);
  const isLegacyBatch = hasKeysArg && hasKeyField;
  const isBatchHop = isLegacyBatch || sourceArgsJsonBatch;

  if (
    sourceArgsJsonBatch &&
    !hasKeyField &&
    isResolveToJsonSourceArgs(resolveTo.sourceArgs) &&
    !joinKeyFieldFromBatchSourceArgs(resolveTo.sourceArgs)
  ) {
    errors.push(
      `@resolveTo on ${locationLabel} uses $batch in sourceArgs without an unambiguous join key; set keyField, use $batch.<path>, or a single-field $batch { key }`,
    );
  }
  if (!sourceArgsJsonBatch) {
    if (hasKeyField && !hasKeysArg) {
      errors.push(
        `@resolveTo on ${locationLabel} specifies a batch join key without keysArg; batch @resolveTo requires keysArg`,
      );
    } else if (hasKeysArg && !hasKeyField) {
      errors.push(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField; batch @resolveTo requires a join key`,
      );
    }
  }
  if (hasValueKeyField && !isBatchHop) {
    errors.push(
      `@resolveTo on ${locationLabel} specifies valueKeyField without a batch @resolveTo configuration`,
    );
  }

  if (resolveTo.keysArg && parseResolveToArgPath(resolveTo.keysArg) == null) {
    errors.push(`@resolveTo on ${locationLabel} has invalid keysArg path "${resolveTo.keysArg}"`);
  }

  if (isResolveToJsonSourceArgs(resolveTo.sourceArgs)) {
    validateResolveToJsonSourceArgsMix(resolveTo.sourceArgs, locationLabel, errors);
  } else {
    validateArgMap(resolveTo.sourceArgs, locationLabel, 'sourceArgs', errors);
  }
  if (isResolveToJsonSourceArgs(resolveTo.additionalArgs)) {
    if (resolveToJsonSourceArgsUsesBatch(resolveTo.additionalArgs)) {
      errors.push(
        `@resolveTo on ${locationLabel} uses $batch in additionalArgs; use sourceArgs for batch mapping`,
      );
    }
  } else {
    validateArgMap(resolveTo.additionalArgs, locationLabel, 'additionalArgs', errors);
  }
  if (resolveTo.resultSelection && resolveTo.result) {
    errors.push(
      `@resolveTo on ${locationLabel} sets both resultSelection and result; use one result mapping form`,
    );
  }
  if (
    isBatchHop &&
    resolveTo.resultSelection &&
    resolveToJsonSourceArgsUsesThis(resolveTo.resultSelection)
  ) {
    errors.push(
      `@resolveTo on ${locationLabel} uses $this in resultSelection on a batch hop; $this is only available on non-batch Fetch hops`,
    );
  }
  return errors;
}

/**
 * True when `sourceArgs` uses valid destination paths, serializable leaf values
 * (strings, finite numbers, booleans, null, arrays, nested objects), and
 * supported interpolation roots (`root`, `args`, `context`, `env`, `info`, `request`).
 */
export function sourceArgsSupportedByResolveToWrite(
  sourceArgs: ResolveToArgMap | undefined,
): boolean {
  const errors: string[] = [];
  validateArgMap(sourceArgs, 'field', 'sourceArgs', errors);
  return errors.length === 0;
}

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
