import {
  getNamedType,
  GraphQLError,
  GraphQLList,
  GraphQLNonNull,
  GraphQLScalarType,
  GraphQLUnionType,
  isEnumType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import type { IStringifyOptions } from 'qs';
import { stringify as qsStringify } from 'qs';
import { entitiesResolver } from '@apollo/subgraph';
import { Logger, type Logger as HiveLogger } from '@graphql-hive/logger';
import { process } from '@graphql-mesh/cross-helpers';
import {
  applySelection,
  evalConnectorsExpr,
  evalConnectorsVarExpr,
  evalPath,
  lookupVar,
  materializeBatchProxies,
  projectBatchVar,
  splitConnectorsMethodCall,
  type ConnectSelectionExtras,
} from '@graphql-mesh/json-selection';
import {
  resolveIncomingHeaderFromContext,
  stringInterpolator,
} from '@graphql-mesh/string-interpolation';
import type { MeshFetch, MeshFetchRequestInit } from '@graphql-mesh/types';
import { getHeadersObj, installQueryField } from '@graphql-mesh/utils';
import { getDirectiveExtensions, memoize1 } from '@graphql-tools/utils';
import { Blob, fetch as defaultFetch, File, FormData } from '@whatwg-node/fetch';
import { fakePromise } from '@whatwg-node/promise-helpers';
import {
  collectConnectBatchKeyPaths,
  isConnectEntityBatchConnector,
} from './entityBatch/detect.js';
import {
  createEntityBatchResolveReference,
  readEntityBatchRepresentations,
} from './entityBatch/loader.js';
import { collectIdKeyPaths } from './entityBatch/rematch.js';
import { validateConnectEntityBatchArgs } from './entityBatch/validate.js';
import { isFileUpload } from './isFileUpload.js';
import { joinConnectorUrl } from './joinConnectorUrl.js';
import { createODataBatchFetch, type ODataBatchMode } from './odataBatch.js';
import {
  appendODataSelectExpand,
  attachExpandedNavFromRaw,
  hasODataMetadataAcceptHeader,
  isODataMetadataAccept,
} from './odataConnectProfile.js';
import { rebuildOpenInputObjects } from './odataOpenInput.js';
import { resolveDataByUnionInputType } from './resolveDataByUnionInputType.js';
import { serializeArgumentsForInterpolation } from './utils.js';
import {
  coerceXmlLeafForGraphQLType,
  isXmlContentType,
  jsObjectToXml,
  looksLikeXml,
  unwrapXmlScalarLeaf,
  xmlToJsObject,
} from './xmlCodec.js';

export { applySelection, type ConnectSelectionExtras };

type ResolveReferenceFn = (reference: any, context: any, info: GraphQLResolveInfo) => any;

/**
 * Object types that should receive `resolveReference` for Query
 * `@connect(entity: true)`.
 *
 * Direct object returns stay as-is. Status / error unions (OpenAPI) wire every
 * `@key` object member; if none carry `@key`, fall back to all object members.
 */
function getConnectEntityReturnTypes(
  // Field maps on object/interface/input share `getFields()`; Query entity
  // fields are output types, but TS keeps the broader field-type union here.
  fieldType: Parameters<typeof getNamedType>[0],
): GraphQLObjectType[] {
  const named = getNamedType(fieldType);
  if (isObjectType(named)) {
    return [named];
  }
  if (!isUnionType(named)) {
    return [];
  }
  const objects = named.getTypes().filter(isObjectType);
  const keyed = objects.filter(t => {
    const keys = getDirectiveExtensions(t as any)?.key;
    return Array.isArray(keys) && keys.length > 0;
  });
  return keyed.length ? keyed : objects;
}

/**
 * Record `__resolveReference` the way `@apollo/subgraph` expects
 * (`extensions.apollo.subgraph.resolveReference`) so we can reuse
 * `entitiesResolver` instead of maintaining our own `_entities` dispatch.
 * Also mirror on `type.resolveReference` for Hive stub hydration helpers / tests.
 */
function setTypeResolveReference(type: GraphQLNamedType, resolveReference: ResolveReferenceFn) {
  const extensions = (type.extensions ??= {}) as Record<string, any>;
  const apollo = (extensions.apollo ??= {});
  const subgraph = (apollo.subgraph ??= {});
  subgraph.resolveReference = resolveReference;
  (type as any).resolveReference = resolveReference;
}

function getTypeResolveReference(type: GraphQLNamedType): ResolveReferenceFn | undefined {
  const fromExtensions = (type.extensions as any)?.apollo?.subgraph?.resolveReference;
  if (typeof fromExtensions === 'function') {
    return fromExtensions;
  }
  const fromType = (type as any).resolveReference;
  return typeof fromType === 'function' ? fromType : undefined;
}

/**
 * `installQueryField` / `mapSchema` rebuilds every type from `toConfig()`, which
 * keeps `extensions.apollo.subgraph.resolveReference` but drops the non-config
 * `type.resolveReference` mirror. Re-attach it for Hive helpers / tests that
 * read the bare property.
 */
function remirrorTypeResolveReferences(schema: GraphQLSchema): void {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }
    const fromExtensions = (type.extensions as any)?.apollo?.subgraph?.resolveReference;
    if (typeof fromExtensions === 'function') {
      (type as any).resolveReference = fromExtensions;
    }
  }
}

/**
 * With `preserveExistingFieldResolvers`, a prior pass / Hive wrapper may leave
 * only a bare `type.resolveReference` (no Apollo extension). `mapSchema` drops
 * that property and remirror cannot restore it. Promote bare fns into
 * extensions before the rebuild; leave already extension-backed resolvers alone.
 */
function promoteBareResolveReferencesToExtensions(schema: GraphQLSchema): void {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }
    const fromExtensions = (type.extensions as any)?.apollo?.subgraph?.resolveReference;
    if (typeof fromExtensions === 'function') {
      continue;
    }
    const bare = (type as any).resolveReference;
    if (typeof bare === 'function') {
      setTypeResolveReference(type, bare);
    }
  }
}

const isListTypeOrNonNullListType = memoize1(function isListTypeOrNonNullListType(
  type: GraphQLOutputType,
) {
  if (isNonNullType(type)) {
    return isListType(type.ofType);
  }
  return isListType(type);
});

type ConnectHttp = {
  GET?: string;
  HEAD?: string;
  POST?: string;
  PUT?: string;
  PATCH?: string;
  DELETE?: string;
  headers?: Array<{ name: string; value?: string; from?: string }>;
  body?: string;
  queryParams?: string;
};

type ConnectorErrors = {
  message?: string;
  extensions?: string;
};

type ConnectArgs = {
  source?: string;
  http?: ConnectHttp;
  selection?: string;
  entity?: boolean;
  errors?: ConnectorErrors;
  isSuccess?: string;
  /** Entity `$batch` settings (`maxSize` chunks representations per HTTP call). */
  batch?: { maxSize?: number | null };
};

type ConnectTemplateVars = {
  args: Record<string, any>;
  thisValue: any;
  env: Record<string, string | undefined>;
  context: any;
  config?: Record<string, any>;
  batch?: Record<string, any>;
};

type SourceArgs = {
  name: string;
  http: {
    baseURL: string;
    headers?: Array<{ name: string; value?: string; from?: string }>;
    queryParams?: string;
    errors?: ConnectorErrors;
    isSuccess?: string;
  };
  errors?: ConnectorErrors;
  isSuccess?: string;
};

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

type JoinDirectiveArgs = {
  graphs?: string[];
  name?: string;
  args?: Record<string, unknown>;
};

/**
 * Mesh compose emits Apollo Router-shaped `@join__directive(name: "connect"|"source")`
 * on the supergraph. Hive Gateway reads those the same way as raw `@connect` / `@source`.
 */
function getJoinDirectivePayloads(
  extensions: Record<string, unknown> | undefined,
  directiveName: 'connect' | 'source',
): Record<string, unknown>[] {
  const joins = extensions?.join__directive as JoinDirectiveArgs[] | undefined;
  if (!joins?.length) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const join of joins) {
    if (join?.name === directiveName && join.args && typeof join.args === 'object') {
      out.push(join.args as Record<string, unknown>);
    }
  }
  return out;
}

function getSourceMap(schema: GraphQLSchema): Map<string, SourceArgs> {
  const schemaExt = getDirectiveExtensions(schema);
  const sources = [
    ...((schemaExt?.source as SourceArgs[] | undefined) || []),
    ...(getJoinDirectivePayloads(schemaExt as Record<string, unknown>, 'source') as SourceArgs[]),
  ];
  const map = new Map<string, SourceArgs>();
  for (const source of sources || []) {
    if (source?.name) {
      map.set(source.name, source);
    }
  }
  return map;
}

export function getConnectArgsFromNode(node: {
  name?: string;
  astNode?: unknown;
  extensions?: unknown;
}): ConnectArgs[] {
  const ext = getDirectiveExtensions(node as any);
  const raw = (ext?.connect as ConnectArgs[] | undefined) || [];
  const fromJoin = getJoinDirectivePayloads(
    ext as Record<string, unknown>,
    'connect',
  ) as ConnectArgs[];
  return [...raw, ...fromJoin];
}

/**
 * Resolve a Connectors / Mesh `{…}` template.
 *
 * When `encodeValues` is set (path / in-URL query templates), each replaced
 * expression value is percent-encoded - Apollo URLPathTemplate semantics - so
 * values like `1?admin=true` cannot break out of a path segment. Leave
 * `encodeValues` off for `@source` baseURL (host/port) and header values.
 *
 * Absolute `http(s)://` values are left raw only when they supply the request
 * target at the start of the path template (e.g. OData `@odata.id` follow-ups
 * in `{$this._odataId}/children`). Query / mid-path inserts stay percent-encoded
 * so URL delimiters in values cannot break out of a component.
 */
function shouldSkipPathEncode(
  path: string,
  value: string,
  skipEncode?: (path: string) => boolean,
  options: { atPathStart?: boolean } = {},
): boolean {
  if (skipEncode?.(path)) {
    return true;
  }
  return !!options.atPathStart && /^https?:\/\//i.test(value);
}

/** Mesh / Connectors path modifier: `{args.title|preEncoded}` / `{$args.title|preEncoded}`. */
export const PATH_PRE_ENCODED_MODIFIER = 'preEncoded';

/**
 * Strip a trailing `|preEncoded` modifier from a template path expression.
 * Used so OpenAPI params that document URI-encoded input can opt in without
 * changing default Apollo-style `encodeURIComponent` for every interpolation.
 */
export function splitPathPreEncodedModifier(path: string): {
  path: string;
  allowPreEncoded: boolean;
} {
  const suffix = `|${PATH_PRE_ENCODED_MODIFIER}`;
  if (path.endsWith(suffix)) {
    return { path: path.slice(0, -suffix.length), allowPreEncoded: true };
  }
  return { path, allowPreEncoded: false };
}

/**
 * Percent-encode a path/query template expression value.
 *
 * Default (Apollo): always `encodeURIComponent`, so a raw `%25` stays literal
 * data (`%2525` on the wire). Opt-in `allowPreEncoded` (Wiki article titles /
 * `|preEncoded` path modifier): when the value already round-trips as a fully
 * encoded URI component, keep it to avoid `%253F` double-encode; otherwise
 * encode (or decode-then-encode once for mixed forms).
 */
export function encodePathTemplateValue(
  value: string,
  options: { allowPreEncoded?: boolean } = {},
): string {
  if (!options.allowPreEncoded || !/%[0-9A-Fa-f]{2}/.test(value)) {
    return encodeURIComponent(value);
  }
  try {
    const decoded = decodeURIComponent(value);
    const reencoded = encodeURIComponent(decoded);
    // Already a correct percent-encoded component (Wiki pre-encoded titles).
    if (reencoded === value) {
      return value;
    }
    // Mixed raw + escapes: normalize to a single encode pass.
    return reencoded;
  } catch {
    return encodeURIComponent(value);
  }
}

/**
 * Stringify an interpolated Connect template value when no parse-rule context is
 * available. Objects/arrays use JSON (same as shared `formatEmbeddedRuleValue`);
 * callers with a rule should prefer that helper so request-header lists still join.
 */
function stringifyTemplateValue(value: unknown): string {
  if (value == null) {
    return '';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

/** Format one embedded placeholder via the shared interpolator helper. */
function formatEmbeddedTemplateValue(
  rule: { key?: string; resolvedSourceKey?: string; replace?: string },
  value: unknown,
): string {
  return stringInterpolator.formatEmbeddedRuleValue(rule, value);
}

function isEmptyTemplateValue(value: unknown): boolean {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

/**
 * Resolve a Connectors / Mesh `{…}` HTTP template via shared string interpolation.
 *
 * Evaluation of `{$args…}`, `{$env…}`, `{$context…}`, `{$this…}`, `{$request.headers…}`,
 * `??` / `?!`, quoted literals, and method chains (`->split` / `->get` / `->match` / …)
 * lives in `@graphql-mesh/string-interpolation`. This wrapper only applies Connect
 * path/query percent-encoding and the `|preEncoded` opt-in.
 */
function resolveTemplate(
  template: string,
  vars: ConnectTemplateVars,
  options: { encodeValues?: boolean; skipEncode?: (path: string) => boolean } = {},
): string {
  if (!template) {
    return '';
  }
  const interpolateArgs = {
    args: vars.args,
    context: vars.context,
    env: vars.env,
    root: vars.thisValue,
    this: vars.thisValue,
    config: vars.config,
    batch: vars.batch,
  };
  if (!options.encodeValues) {
    // Strip Connect-only `|preEncoded` only from `{…}` placeholder inners so quoted
    // literals such as `$("a|preEncoded}")` stay intact.
    const rules = stringInterpolator.parseRules(template);
    if (!rules.length) {
      const interpolated = stringInterpolator.parse(template, interpolateArgs);
      return isEmptyTemplateValue(interpolated) ? '' : stringifyTemplateValue(interpolated);
    }
    let result = '';
    let lastIndex = 0;
    for (const rule of rules) {
      const idx =
        typeof rule.index === 'number' ? rule.index : template.indexOf(rule.replace, lastIndex);
      if (idx < 0 || idx < lastIndex) {
        continue;
      }
      result += stringInterpolator.expandOutsideBraces(template.slice(lastIndex, idx));
      const inner = String(rule.replace).slice(1, -1);
      const { path: cleanPath } = splitPathPreEncodedModifier(inner);
      const value = stringInterpolator.parse(`{${cleanPath}}`, interpolateArgs);
      result += isEmptyTemplateValue(value)
        ? ''
        : formatEmbeddedTemplateValue(
            { ...rule, key: cleanPath, resolvedSourceKey: cleanPath },
            value,
          );
      lastIndex = idx + String(rule.replace).length;
    }
    result += stringInterpolator.expandOutsideBraces(template.slice(lastIndex));
    return result;
  }
  // Encode each `{expr}` replacement individually (not the whole URL).
  // Parse rules on the raw template so `$("a{b}")` literals are not treated as
  // placeholders; expand standalone `$()` only in the literal segments.
  const rules = stringInterpolator.parseRules(template);
  if (!rules.length) {
    return stringInterpolator.expandOutsideBraces(template);
  }
  let result = '';
  let lastIndex = 0;
  for (const rule of rules) {
    const idx =
      typeof rule.index === 'number' ? rule.index : template.indexOf(rule.replace, lastIndex);
    if (idx < 0 || idx < lastIndex) {
      continue;
    }
    result += stringInterpolator.expandOutsideBraces(template.slice(lastIndex, idx));
    const atPathStart = lastIndex === 0 && idx === 0 && result.length === 0;
    const inner = String(rule.replace).slice(1, -1);
    const { path: cleanPath, allowPreEncoded } = splitPathPreEncodedModifier(inner);
    const placeholder = allowPreEncoded ? `{${cleanPath}}` : rule.replace;
    let value = stringInterpolator.parse(placeholder, interpolateArgs);
    // Connect path `:default`: null / "" select the default (Mesh sole-placeholder
    // keeps typed null; empty args without a default still stay empty). Apply the
    // original rule modifiers so `|uppercase` matches the shared undefined path.
    if (
      (value === null || value === '') &&
      rule.alternativeText != null &&
      rule.alternativeText !== ''
    ) {
      value = stringInterpolator.applyModifiers(
        rule.modifiers,
        stringInterpolator.expandDefaultText(rule.alternativeText),
        interpolateArgs,
      );
    }
    if (!isEmptyTemplateValue(value)) {
      const asString = formatEmbeddedTemplateValue(
        { ...rule, key: cleanPath, resolvedSourceKey: cleanPath },
        value,
      );
      result += shouldSkipPathEncode(cleanPath, asString, options.skipEncode, { atPathStart })
        ? asString
        : encodePathTemplateValue(asString, { allowPreEncoded });
    }
    lastIndex = idx + rule.replace.length;
  }
  result += stringInterpolator.expandOutsideBraces(template.slice(lastIndex));
  return result;
}

/**
 * Form-urlencoded bodies still use qs. Query params use
 * `serializeConnectQueryParams` (scalars + repeated arrays only); nested object
 * flattening is not applied here — loaders bake deepObject / brackets / JSON
 * into `http.queryParams`.
 */
const defaultQsOptions: IStringifyOptions = {
  indices: false,
};

/**
 * `http.queryParams` wire encoding: scalars as `k=v`, arrays as repeated `k=v`,
 * null/undefined omitted. Object values (and object array items) are rejected —
 * loaders must expand keys or emit `->jsonStringify()` in the selection.
 */
function connectQueryParamsObjectError(path: string): Error {
  return new Error(
    `http.queryParams value at "${path}" evaluated to an object. ` +
      `Expand object keys in the selection (for example "filter[gt]": $args.filter.gt) ` +
      `or use ->jsonStringify().`,
  );
}

function serializeConnectQueryParams(params: Record<string, any>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (item == null) continue;
        if (typeof item === 'object') {
          throw connectQueryParamsObjectError(`${key}[${i}]`);
        }
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
      }
      continue;
    }
    if (typeof value === 'object') {
      throw connectQueryParamsObjectError(key);
    }
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.join('&');
}

/**
 * True when `expr` is exactly one balanced `$()` literal, optionally followed by a
 * method chain (`$({"x":1})->jsonStringify()`). Mixed Mesh templates such as
 * `$("item")-{$args.id}` stay false so they hit `resolveTemplate`.
 */
function isCompleteConnectorsLiteralExpr(expr: string): boolean {
  if (!expr.startsWith('$(')) {
    return false;
  }
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  for (let i = 1; i < expr.length; i++) {
    const c = expr[i];
    if (inQuote) {
      if (c === '\\' && i + 1 < expr.length) {
        i++;
        continue;
      }
      if (c === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inQuote = c;
      continue;
    }
    if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0) {
        if (i === expr.length - 1) {
          return true;
        }
        const rest = expr.slice(i + 1);
        if (!rest.startsWith('->')) {
          return false;
        }
        // Confirm the whole expr is `$()` plus method suffixes (quote-aware).
        let cur = expr;
        let ultimateLeft: string | null = null;
        let split = splitConnectorsMethodCall(cur);
        while (split) {
          ultimateLeft = split.left;
          cur = split.left;
          split = splitConnectorsMethodCall(cur);
        }
        return ultimateLeft === expr.slice(0, i + 1);
      }
    }
  }
  return false;
}

/**
 * Connect `http.queryParams` object mapping:
 * - bare `$args` (spread GraphQL args; null omitted)
 * - named fields: `id: $args.ids`, `limit: $(10)`
 * - object / line literals used by OpenAPI / OData emit
 *
 * Null values are omitted. Arrays repeat the parameter name (`id=1&id=2`).
 * Source then connect queryParams append in order without deleting prior keys.
 * OpenAPI styles (deepObject / brackets / comma / JSON) must already be baked
 * into the selection by loaders — this path does not apply queryStringOptions.
 */
function applyQueryParams(
  fullPath: string,
  queryParamsSelection: string | undefined,
  vars: ConnectTemplateVars,
  resolveArg?: (argName: string, value: any, opts?: { listElement?: boolean }) => any,
): string {
  if (!queryParamsSelection) {
    return fullPath;
  }
  const params = collectQueryParams(queryParamsSelection, vars, resolveArg);
  if (!Object.keys(params).length) {
    return fullPath;
  }
  const serialized = serializeConnectQueryParams(params);
  if (!serialized) {
    return fullPath;
  }
  // Source then connect queryParams append in order; duplicate keys are kept.
  const abs = /^https?:\/\//i.test(fullPath);
  const url = abs ? new URL(fullPath) : new URL(fullPath, 'http://mesh.local/');
  const existing = url.search.startsWith('?') ? url.search.slice(1) : url.search;
  url.search = existing ? `?${existing}&${serialized}` : `?${serialized}`;
  if (abs) {
    return url.toString();
  }
  // Preserve relative paths (no forced leading slash) for Mesh test mocks.
  const leadingSlash = fullPath.startsWith('/');
  let pathPart = url.pathname;
  if (!leadingSlash && pathPart.startsWith('/')) {
    pathPart = pathPart.slice(1);
  }
  return `${pathPart}${url.search}`;
}

function collectQueryParams(
  queryParamsSelection: string,
  vars: ConnectTemplateVars,
  resolveArg?: (argName: string, value: any, opts?: { listElement?: boolean }) => any,
): Record<string, any> {
  const trimmed = queryParamsSelection.trim();
  // Bare `$args` spreads GraphQL arguments; null/undefined omitted.
  if (trimmed === '$args' || trimmed === '{$args}') {
    const params: Record<string, any> = {};
    for (const [key, raw] of Object.entries(vars.args ?? {})) {
      let value = raw;
      if (value == null) continue;
      if (resolveArg) {
        value = resolveArg(key, value);
      }
      if (value == null) continue;
      params[key] = value;
    }
    return params;
  }

  const entries = parseQueryParamsEntries(queryParamsSelection);
  const params: Record<string, any> = {};
  for (const [key, expr] of entries) {
    // `$args` line inside an object mapping spreads GraphQL arguments (same as
    // a whole-selection bare `$args`); later lines can add static literals.
    if (key === '$args' && (expr === '$args' || expr === '{$args}')) {
      for (const [argKey, raw] of Object.entries(vars.args ?? {})) {
        let value = raw;
        if (value == null) continue;
        if (resolveArg) {
          value = resolveArg(argKey, value);
        }
        if (value == null) continue;
        params[argKey] = value;
      }
      continue;
    }
    const exprTrimmed = expr.trim();
    // Peel trailing `->jsonStringify()` so resolveArg can unwrap @oneOf and baked
    // remaps can rename fields on the object before JSON conversion.
    const jsonStringify = exprTrimmed.endsWith('->jsonStringify()');
    const evalExpr = jsonStringify
      ? exprTrimmed.slice(0, -'->jsonStringify()'.length).trim()
      : exprTrimmed;
    const selectionVars: ConnectTemplateVars = {
      args: vars.args,
      thisValue: vars.thisValue,
      env: vars.env,
      context: vars.context,
      config: vars.config || {},
      batch: vars.batch,
    };
    // Complete `$()` literals (incl. `$({"x":1})`) must hit evalConnectorsExpr before
    // the braced-template check; mixed values like `$("item")-{$args.id}` stay on
    // resolveTemplate. Mesh `{…}` placeholders also use resolveTemplate.
    // Loader / hand-written baked `$args.foo { "min-price": min_price }` remaps
    // use applySelection on the (oneOf-unwrapped) arg object.
    let value: any;
    const argSubMatch = /^(?:\$args|\{args)\.(\w+)\s*\{([\s\S]*)\}$/.exec(evalExpr);
    if (argSubMatch) {
      // Unwrap @oneOf first; baked subselection owns upstream JSON names.
      let obj = vars.args?.[argSubMatch[1]];
      if (resolveArg) {
        obj = resolveArg(argSubMatch[1], obj);
      }
      value = applySelection(argSubMatch[2], obj ?? {}, { vars: selectionVars });
    } else if (isCompleteConnectorsLiteralExpr(evalExpr)) {
      value = evalConnectorsExpr(evalExpr, vars);
    } else if (evalExpr.includes('{')) {
      value = resolveTemplate(evalExpr, vars);
    } else {
      value = evalConnectorsExpr(evalExpr, vars);
    }
    if (value == null) continue;
    // Recover oneOf / sanitized input names for whole-argument mappings
    // (`$args.foo` / `$args.foo->jsonStringify()`) and for a selected list
    // element (`$args.items->get(0)`), using the element input type so we do
    // not re-wrap the object as a list. Other property paths keep the leaf.
    // Skip when a baked `$args.foo { … }` subselection already ran above.
    const wholeArgMatch = !argSubMatch ? /^(?:\$args|\{args)\.(\w+)$/.exec(evalExpr) : null;
    const listElemMatch = !argSubMatch
      ? /^(?:\$args|\{args)\.(\w+)->get\(\d+\)$/.exec(evalExpr)
      : null;
    if (wholeArgMatch && resolveArg) {
      value = resolveArg(wholeArgMatch[1], value);
    } else if (listElemMatch && resolveArg) {
      value = resolveArg(listElemMatch[1], value, { listElement: true });
    }
    if (jsonStringify) {
      value = JSON.stringify(value);
    }
    params[key] = value;
  }
  return params;
}

function parseQueryParamsEntries(selection: string): Array<[string, string]> {
  const trimmed = selection.trim();
  const body = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed;
  const entries: Array<[string, string]> = [];
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim().replace(/,$/, '');
    if (!line || line.startsWith('#')) continue;
    // Bare `$args` / `{$args}` line = spread GraphQL args into the mapping.
    if (line === '$args' || line === '{$args}') {
      entries.push(['$args', '$args']);
      continue;
    }
    let key: string;
    let expr: string;
    if (line.startsWith('"') || line.startsWith("'")) {
      const quote = line[0];
      const end = line.indexOf(quote, 1);
      if (end === -1) continue;
      key = line.slice(1, end);
      const after = line.slice(end + 1).trim();
      if (!after.startsWith(':')) continue;
      expr = after.slice(1).trim();
    } else {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      key = line.slice(0, colon).trim();
      expr = line.slice(colon + 1).trim();
    }
    entries.push([key, expr]);
  }
  return entries;
}

function applyHeaders(
  headers: Record<string, string>,
  mappings: Array<{ name: string; value?: string; from?: string }> | undefined,
  vars: ConnectTemplateVars,
) {
  if (!mappings) return;
  for (const mapping of mappings) {
    if (mapping.from) {
      const incoming = resolveIncomingHeaderFromContext(vars.context, mapping.from);
      if (incoming != null) {
        headers[mapping.name.toLowerCase()] = incoming;
      }
    } else if (mapping.value != null) {
      const resolved = resolveTemplate(mapping.value, vars);
      if (resolved == null) {
        continue;
      }
      // Skip empty interpolations from missing context/env, but still send an
      // explicitly provided empty GraphQL argument (`$args.x` / `{args.input.token}` === '').
      if (resolved === '') {
        const raw = String(mapping.value).trim();
        const unwrapped = raw.replace(/^\{/, '').replace(/\}$/, '').trim();
        if (!(
          unwrapped.startsWith('$args') ||
          unwrapped.startsWith('args.') ||
          unwrapped.startsWith('args[')
        )) {
          continue;
        }
        const path = unwrapped.startsWith('$') ? unwrapped : `$${unwrapped}`;
        const argVal = lookupVar(path, vars);
        if (argVal === undefined || argVal === null) {
          continue;
        }
      }
      headers[mapping.name.toLowerCase()] = String(resolved);
    }
  }
}

/**
 * Copy `@odata.*` control properties from the raw JSON entity onto the Connectors
 * selection result so Hive residual OData resolvers (nav / bound ops) still see
 * `@odata.id` when the selection is not bare `$`.
 */
export function preserveODataEntityMetadata(selected: any, raw: any): any {
  if (selected == null || raw == null || typeof selected !== 'object') {
    return selected;
  }
  if (Array.isArray(selected)) {
    const rawItems = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { value?: unknown })?.value)
        ? (raw as { value: unknown[] }).value
        : null;
    if (!rawItems) {
      return selected;
    }
    return selected.map((item, i) => preserveODataEntityMetadata(item, rawItems[i]));
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return selected;
  }
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (key.startsWith('@odata.') && (selected as Record<string, unknown>)[key] === undefined) {
      (selected as Record<string, unknown>)[key] = (raw as Record<string, unknown>)[key];
    }
  }
  return selected;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Ensure `_odataId` is set for nested OData `@connect` paths when the upstream
 * omitted `@odata.id` (`odata.metadata=minimal`).
 */
export function ensureODataIdField(selected: any, raw: any, requestOriginPath: string): any {
  if (selected == null || typeof selected !== 'object') {
    return selected;
  }
  if (Array.isArray(selected)) {
    const rawItems = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { value?: unknown })?.value)
        ? (raw as { value: unknown[] }).value
        : null;
    const base = requestOriginPath ? stripTrailingSlash(requestOriginPath) : '';
    return selected.map((item, i) => {
      // List members under `odata.metadata=minimal` omit `@odata.id`. Prefer
      // `collectionUrl/key` over the bare collection URL so nested
      // `{$this._odataId}/Nav` resolves (`…/Trips/0/PlanItems`).
      const rawItem = rawItems?.[i];
      if (
        item != null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        base &&
        (item as Record<string, unknown>)._odataId == null
      ) {
        const rec = item as Record<string, unknown>;
        const rawRec =
          rawItem != null && typeof rawItem === 'object' && !Array.isArray(rawItem)
            ? (rawItem as Record<string, unknown>)
            : undefined;
        const fromRaw = rawRec?.['@odata.id'];
        if (typeof fromRaw === 'string' && fromRaw) {
          rec._odataId = stripTrailingSlash(fromRaw);
        } else {
          const key =
            rec.TripId ??
            rec.PlanItemId ??
            rec.UserName ??
            rec.id ??
            rec.Id ??
            rawRec?.TripId ??
            rawRec?.PlanItemId ??
            rawRec?.UserName ??
            rawRec?.id ??
            rawRec?.Id;
          if (key != null && key !== '') {
            rec._odataId = `${base}/${key}`;
          }
        }
      }
      return ensureODataIdField(item, rawItem, requestOriginPath);
    });
  }
  const record = selected as Record<string, unknown>;
  if (record._odataId == null || record._odataId === '') {
    const fromRaw =
      (typeof record['@odata.id'] === 'string' && record['@odata.id']) ||
      (raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)['@odata.id']
        : undefined);
    const id =
      (typeof fromRaw === 'string' && fromRaw) ||
      (requestOriginPath ? stripTrailingSlash(requestOriginPath) : '');
    if (id) {
      record._odataId = stripTrailingSlash(String(id));
    }
  } else if (typeof record._odataId === 'string') {
    record._odataId = stripTrailingSlash(record._odataId);
  }
  return selected;
}

/**
 * Evaluate a Connectors mapping expression used by `errors.*` / `isSuccess`.
 * Bare paths like `error.message` are relative to the response body (Apollo docs).
 */
function evalMappingExpression(
  expr: string | undefined,
  root: any,
  extras: ConnectSelectionExtras,
): any {
  if (expr == null || expr === '') return undefined;
  const trimmed = expr.trim();
  if (
    trimmed.startsWith('$') ||
    trimmed.includes('->') ||
    trimmed.includes('{') ||
    /^[A-Za-z_$]/.test(trimmed)
  ) {
    // Object / multi-field selection for errors.extensions
    if (trimmed.includes('\n') || (trimmed.includes(':') && !trimmed.startsWith('$'))) {
      try {
        return applySelection(trimmed, root, extras);
      } catch {
        /* fall through to path */
      }
    }
    if (trimmed.startsWith('$') || trimmed.includes('->')) {
      return evalPath(trimmed, root, extras);
    }
    // Bare path: `error.message` → root.error.message
    return evalPath(`$.${trimmed}`, root, extras);
  }
  return trimmed;
}

function pickHttp(http: ConnectHttp | undefined): { method: string; path: string } | undefined {
  if (!http) return undefined;
  for (const method of HTTP_METHODS) {
    if (http[method]) {
      return { method, path: http[method]! };
    }
  }
  return undefined;
}

/**
 * Detect raw binary request bodies (stream / Blob / Buffer / non-JSON Content-Type).
 * Prefer the runtime value shape and Content-Type - not GraphQL scalar names.
 *
 * Structured Content-Types (including `multipart/form-data`) win over value shape:
 * a File/Blob arg named `input` must not steal the raw-binary branch when the
 * connector asks for multipart form parts.
 */
function isRawBinaryConnectBody(input: unknown, contentType: string | undefined): boolean {
  if (contentType) {
    const ct = contentType.toLowerCase();
    // Structured body encodings keep the JSON / form / multipart paths below.
    if (
      ct.includes('json') ||
      ct.includes('xml') ||
      ct.startsWith('text/') ||
      ct.includes('form-urlencoded') ||
      ct.includes('multipart/form-data')
    ) {
      return false;
    }
  }
  // Value shape: graphql-upload streams, Blob/File, Buffer - not GraphQL type names.
  if (isFileUpload(input)) {
    return true;
  }
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return true;
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(input)) {
    return true;
  }
  if (!contentType) {
    return false;
  }
  // Any other explicit Content-Type (octet-stream, image/*, …) → raw body.
  return true;
}

/**
 * Deep-clone plain JSON-like values for union-input recovery, but keep File /
 * Blob / graphql-upload (`createReadStream`) values by reference - `structuredClone`
 * throws `DataCloneError` on those and would break multipart `$args.input` bodies.
 */
function clonePreservingUploads(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (
    isFileUpload(value) ||
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function' ||
    (typeof Blob !== 'undefined' && value instanceof Blob)
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(clonePreservingUploads);
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      clonePreservingUploads(v),
    ]),
  );
}

/**
 * Evaluate `@connect(http.body:)` JSONSelection to a JS value (object/array/scalar).
 * Callers serialize as JSON, XML (FXP), or form-urlencoded as needed.
 */
function evaluateConnectBodySelection(
  bodySelection: string | undefined,
  vars: ConnectTemplateVars,
  opts: {
    schema?: GraphQLSchema;
    field?: GraphQLField<any, any>;
    /** Flatten OData open-type `rest` bags only - never rewrite ordinary REST inputs. */
    odataOpenTypes?: boolean;
  } = {},
): any {
  if (!bodySelection) return undefined;
  const trimmed = bodySelection.trim();
  const flattenOpen = Boolean(opts.odataOpenTypes);

  const recoverInput = (value: any, argName: string) => {
    if (value == null || !opts.schema || !opts.field) {
      return value;
    }
    const argDef = opts.field.args?.find(arg => arg.name === argName);
    if (!argDef) {
      return value;
    }
    // Do not structuredClone uploads (`createReadStream` / File / Blob) - they are
    // not structured-cloneable and must stay live for multipart body parts.
    return resolveDataByUnionInputType(
      value && typeof value === 'object' ? clonePreservingUploads(value) : value,
      argDef.type,
      opts.schema,
    );
  };

  const selectionVars: ConnectTemplateVars = {
    args: vars.args,
    thisValue: vars.thisValue,
    env: vars.env,
    context: vars.context,
    config: vars.config || {},
    batch: vars.batch,
  };
  // Object body with baked base literals + `...$args.input` (Connectors-friendly merge).
  if (trimmed.startsWith('{') && trimmed.includes('$args')) {
    const recoveredArgs = { ...vars.args };
    if ('input' in recoveredArgs) {
      recoveredArgs.input = recoverInput(recoveredArgs.input, 'input');
      if (flattenOpen && recoveredArgs.input != null && typeof recoveredArgs.input === 'object') {
        rebuildOpenInputObjects(recoveredArgs.input);
      }
    }
    return applySelection(trimmed, {}, { vars: { ...selectionVars, args: recoveredArgs } });
  }
  if (trimmed === '$args') {
    // Only clone+flatten when open-type `rest` is present - leave bound-action
    // arg objects alone (no clone); open-type bodies are plain JSON values.
    const args = vars.args;
    const needsFlatten =
      flattenOpen &&
      args != null &&
      typeof args === 'object' &&
      ('rest' in args ||
        (args.input != null && typeof args.input === 'object' && 'rest' in args.input));
    if (needsFlatten) {
      // `vars.args` may be a Proxy (serializeArgumentsForInterpolation) -
      // structuredClone rejects Proxies, so materialize plain values first.
      const plain: Record<string, unknown> = {};
      for (const key of Object.keys(args as object)) {
        plain[key] = (args as Record<string, unknown>)[key];
      }
      const clone = structuredClone(plain);
      rebuildOpenInputObjects(clone);
      return clone;
    }
    return args;
  }
  if (trimmed === '$args.input' || trimmed.startsWith('$args.input')) {
    const input = recoverInput(vars.args.input, 'input');
    // Open-type OData inputs carry overflow under `rest` - flatten into the body.
    if (flattenOpen && input != null && typeof input === 'object') {
      rebuildOpenInputObjects(input);
    }
    // `$args.input { alias: field }` subselection
    const subMatch = trimmed.match(/^\$args\.input\s*\{([\s\S]*)\}$/);
    if (subMatch) {
      // Keep `$config` / `$env` / … available inside the subselection.
      return applySelection(subMatch[1], input, { vars: selectionVars });
    }
    if (trimmed === '$args.input') {
      return input;
    }
  }
  if (trimmed.startsWith('$args.')) {
    const pathMatch = trimmed.match(/^\$args\.(\w+)(\s*\{([\s\S]*)\})?$/);
    if (pathMatch) {
      const value = recoverInput(vars.args[pathMatch[1]], pathMatch[1]);
      if (pathMatch[3] != null) {
        return applySelection(pathMatch[3], value, { vars: selectionVars });
      }
      return value;
    }
  }
  if (trimmed.startsWith('$({') && trimmed.endsWith('})')) {
    try {
      return JSON.parse(trimmed.slice(2, -1));
    } catch {
      /* fall through */
    }
  }
  // Multi-field / nested body selections (`"soap:Envelope": { … id: $args.id }`) need
  // `$args` / `$this` via extras.vars. Root is `vars.args` so bare paths (`name`, `$`)
  // resolve request arguments (Apollo `http.body: "name"` / `"$"`).
  try {
    return applySelection(trimmed, vars.args, { vars: selectionVars });
  } catch {
    return vars.args;
  }
}

/** OData-only Connectors runtime opts (mirrors `@transport(options: { odata: … })`). */
export type ConnectODataOptions = {
  /** `$expand` selected nav and prefer embedded values over per-nav HTTP. */
  expandNavProps?: boolean;
  /** Coalesce sibling `@connect` HTTP into `POST /$batch`. */
  batch?: ODataBatchMode;
  /** Shared DataLoader fetch - usually created by `processConnectDirectives`. */
  batchFetch?: ReturnType<typeof createODataBatchFetch>;
  /** Extra credential header names for `/$batch` partition / outer forward. */
  securityHeaderNames?: readonly string[];
};

export type ConnectFieldResolverOptions = {
  globalFetch?: MeshFetch;
  log?: HiveLogger;
  timeout?: number;
  /** qs options for form-urlencoded request bodies only (not queryParams). */
  queryStringOptions?: IStringifyOptions;
  odata?: ConnectODataOptions;
  /**
   * Arbitrary map exposed as `$config` / `{$config…}` in Connect HTTP templates
   * and JSON Selection. Forwarded from `ConnectTransportOptions.config` /
   * `transportEntry.options.config` via `processDirectives`.
   */
  config?: Record<string, any>;
  /**
   * When true, skip installing `@connect` resolvers on fields that already have
   * a `resolve` function (e.g. wrapSchema rename proxies). Used by the
   * `additionalTypeDefs` reprocess pass in legacy `get-mesh`.
   */
  preserveExistingFieldResolvers?: boolean;
};

/**
 * Custom nav args (e.g. `limit`) cannot ride `$expand`; queryOptions alone can.
 * Prefer-embedded must not skip the connector when those args need a dedicated GET.
 */
function navArgsRequireDedicatedFetch(args: Record<string, unknown> | null | undefined): boolean {
  if (args == null || typeof args !== 'object') {
    return false;
  }
  for (const key of Object.keys(args)) {
    if (key === 'queryOptions') {
      continue;
    }
    if (args[key] != null) {
      return true;
    }
  }
  return false;
}

/** Marks a mapped Connectors selection result so prefer-embedded can skip rematch. */
const ODATA_SELECTION_APPLIED = Symbol.for('@graphql-mesh/odata.selectionApplied');

/** Identity / bare path - applySelection returns raw; do not tag nested pass-through. */
function isRawPassThroughSelection(selection: string): boolean {
  const t = selection.trim();
  if (!t || t === '$' || t === '$root') {
    return true;
  }
  // Bare `$.value` / `$.person` with no `{ … }` mapping block.
  return /^\$(\.[A-Za-z_][\w]*)+$/.test(t);
}

/**
 * Body of a root `$.name { … }` wrapper when that wraps the whole selection.
 * Covers OData `$.value { … }` and hand-written roots like `$.person { … }` so
 * nestedMappedSelections sees `orders`, not the wrapper name `person`.
 */
function dollarRootSelectionBody(selection: string): string | null {
  const trimmed = selection.trim();
  const m = /^\$\.([A-Za-z_][\w]*)\s*\{/.exec(trimmed);
  if (!m) return null;
  const open = trimmed.indexOf('{', m.index);
  if (open < 0) return null;
  let depth = 0;
  let close = -1;
  for (let i = open; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) {
    return trimmed.slice(open + 1);
  }
  // Only unwrap when this `{ … }` is the whole selection (root wrapper).
  if (trimmed.slice(close + 1).trim() !== '') {
    return null;
  }
  return trimmed.slice(open + 1, close);
}

/**
 * Fields at this selection level that have an explicit `{ … }` subselection
 * (actually mapped). Pass-through paths like `Orders` / `orders: Orders` without
 * braces are omitted so raw expand children stay unmarked for nav rematch.
 */
function nestedMappedSelections(selection: string): Map<string, string> {
  const map = new Map<string, string>();
  const body = dollarRootSelectionBody(selection) ?? selection.trim();
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i]!)) i++;
    if (i >= body.length) break;
    const rest = body.slice(i);
    // `orders: Orders { … }` or `Orders { … }` or `orders { … }`
    const m = /^([A-Za-z_][\w]*)\s*(?::\s*[A-Za-z_][\w]*)?\s*\{/.exec(rest);
    if (!m) {
      i++;
      continue;
    }
    const gqlName = m[1]!;
    const open = i + m[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let j = open; j < body.length; j++) {
      const c = body[j];
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close < 0) break;
    map.set(gqlName, body.slice(open + 1, close));
    i = close + 1;
  }
  return map;
}

/**
 * Mark values a selection actually mapped. Raw `$` pass-through is left unmarked
 * so prefer-embedded can still run nav selections like `$.value { id name: Name }`.
 * Explicit nested mappings (`orders: Orders { id name: Name }`) stay marked so
 * rematch does not wipe already-mapped fields.
 */
function markSelectionApplied(value: unknown, selection = ''): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const trimmed = selection.trim();
  if (isRawPassThroughSelection(trimmed)) {
    return value;
  }

  const rootBody = dollarRootSelectionBody(trimmed);
  if (Array.isArray(value)) {
    // `$.value { … }` list mapping - mark each item with the entity body.
    const itemSelection = rootBody ?? trimmed;
    for (const item of value) {
      markSelectionApplied(item, itemSelection);
    }
    return value;
  }

  Object.defineProperty(value, ODATA_SELECTION_APPLIED, {
    value: true,
    enumerable: false,
    configurable: true,
  });

  const nested = nestedMappedSelections(rootBody ?? trimmed);
  const obj = value as Record<string, unknown>;
  for (const [fieldName, subSelection] of nested) {
    if (Object.prototype.hasOwnProperty.call(obj, fieldName)) {
      markSelectionApplied(obj[fieldName], subSelection);
      continue;
    }
    const found = Object.keys(obj).find(k => k.toLowerCase() === fieldName.toLowerCase());
    if (found) {
      markSelectionApplied(obj[found], subSelection);
    }
  }
  return value;
}

/**
 * Body of the primary selection object (`$.value { … }` or first `{ … }`), else
 * the whole string. Nested blocks inside that body are stripped so alias scans
 * stay at this level - `customer: Customer { id: Id }` must not prove the outer
 * nav value is already mapped.
 */
function selectionTopLevelAliasScanTarget(selection: string): string {
  const trimmed = selection.trim();
  const valueMatch = /\$\.value\s*\{/.exec(trimmed);
  let open = -1;
  if (valueMatch) {
    open = trimmed.indexOf('{', valueMatch.index);
  } else {
    open = trimmed.indexOf('{');
  }
  let body = trimmed;
  if (open >= 0) {
    let depth = 0;
    let close = -1;
    for (let i = open; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    body = close >= 0 ? trimmed.slice(open + 1, close) : trimmed.slice(open + 1);
  }
  let out = '';
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{') {
      depth++;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      out += c;
    }
  }
  return out;
}

/** True when prefer-embedded value is already GraphQL-shaped (do not re-run selection). */
function navValueAlreadyMapped(embedded: unknown, selection: string): boolean {
  const sample = Array.isArray(embedded)
    ? embedded.find(item => item != null && typeof item === 'object')
    : embedded;
  if (sample == null || typeof sample !== 'object' || Array.isArray(sample)) {
    return false;
  }
  const obj = sample as Record<string, unknown>;
  // Explicit parent-applied selection marker (set after applySelection on this value).
  if (Object.prototype.hasOwnProperty.call(obj, ODATA_SELECTION_APPLIED)) {
    return true;
  }
  if ('__typename' in obj) {
    return true;
  }
  // Only top-level remaps in this field's selection (ignore nested object aliases).
  const topLevel = selectionTopLevelAliasScanTarget(selection);
  for (const match of topLevel.matchAll(/\b([A-Za-z_][\w]*)\s*:\s*([A-Za-z_][\w]*)\b/g)) {
    const gqlName = match[1];
    const wireName = match[2];
    if (!gqlName || !wireName || gqlName === wireName) {
      continue;
    }
    if (gqlName.startsWith('$') || gqlName === '__typename') {
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(obj, gqlName) &&
      !Object.prototype.hasOwnProperty.call(obj, wireName)
    ) {
      return true;
    }
  }
  return false;
}

function buildBody(
  bodySelection: string | undefined,
  vars: {
    args: Record<string, any>;
    thisValue: any;
    env: Record<string, string | undefined>;
    context: any;
    config?: Record<string, any>;
  },
  opts: {
    schema?: GraphQLSchema;
    field?: GraphQLField<any, any>;
    /** Flatten OData open-type `rest` bags only - never rewrite ordinary REST inputs. */
    odataOpenTypes?: boolean;
  } = {},
): string | undefined {
  const value = evaluateConnectBodySelection(bodySelection, vars, opts);
  if (value === undefined) return undefined;
  // Materialize `$batch` proxies before stringify so own `length` + `toJSON`
  // parent fields cannot collapse the serialized array to `[]`.
  return JSON.stringify(materializeBatchProxies(value));
}

export function addConnectFieldResolver(
  schema: GraphQLSchema,
  field: GraphQLField<any, any>,
  connectArgs: ConnectArgs,
  opts: ConnectFieldResolverOptions = {},
  /** Declaring type of `field` — required to tell same-name fields on other types apart. */
  declaringTypeName?: string,
) {
  // Second pass after `additionalTypeDefs` / wrapSchema: keep rename proxies and any
  // already-wired connect resolver - never assign `field.resolve` again.
  if (opts.preserveExistingFieldResolvers && typeof field.resolve === 'function') {
    return;
  }
  const log = opts.log || new Logger({ prefix: 'connect' });
  const sources = getSourceMap(schema);
  const source = connectArgs.source ? sources.get(connectArgs.source) : undefined;
  const picked = pickHttp(connectArgs.http);
  // Schema/field qs + timeout come from `@transport(options:)` / serve-time entry.
  const queryStringOptions: IStringifyOptions = { ...opts.queryStringOptions };
  const timeout = opts.timeout;
  const expandNavProps = Boolean(opts.odata?.expandNavProps);
  const odataBatchFetch = opts.odata?.batchFetch;
  // Prefer-embedded: expandNavProps + literal `@source` Accept `odata.metadata=…`.
  // Schema-static - no per-call header resolve / empty arg stubs.
  const preferEmbeddedNav = expandNavProps && hasODataMetadataAcceptHeader(source?.http?.headers);

  field.resolve = async (root, args, context, info: GraphQLResolveInfo) => {
    // After `installQueryField` / `mapSchema`, prefer the runtime field from `info`
    // so scalar serialize/parse match the schema GraphQL executed against (not the
    // pre-rebuild instances captured when this resolver was first attached).
    const runtimeField =
      info?.parentType && 'getFields' in info.parentType
        ? ((info.parentType as GraphQLObjectType).getFields()[info.fieldName] as
            GraphQLField<any, any> | undefined)
        : undefined;
    // hydrateEntityStubFieldResolvers forwards another field's `info` into
    // resolveReference → this connector. Keep the connector's own field for
    // argument metadata when `info` is a different coordinate (same name on
    // another type, e.g. Product.product vs Query.product).
    const sameCoordinate =
      !!runtimeField &&
      runtimeField.name === field.name &&
      (!declaringTypeName || info?.parentType?.name === declaringTypeName);
    const activeField = sameCoordinate ? runtimeField : field;
    const activeSchema = info?.schema || schema;

    // When `$expand` / parent selection already put this field on `root`, skip HTTP.
    // Apollo may skip via planner; Hive always invokes the field resolver.
    // Non-queryOptions nav args are excluded from `$expand` - never reuse embedded
    // for those (connector must apply limit/filter args via its own HTTP).
    const navArgsNeedFetch = navArgsRequireDedicatedFetch(args);
    if (
      preferEmbeddedNav &&
      !navArgsNeedFetch &&
      root != null &&
      typeof root === 'object' &&
      info?.fieldName &&
      Object.prototype.hasOwnProperty.call(root, info.fieldName) &&
      (root as Record<string, unknown>)[info.fieldName] != null
    ) {
      const embedded = (root as Record<string, unknown>)[info.fieldName];
      const selection = connectArgs.selection || '$';
      const parentId =
        typeof (root as Record<string, unknown>)._odataId === 'string'
          ? ((root as Record<string, unknown>)._odataId as string)
          : '';
      // Expanded members need `/People/p/Orders/o`, not `/People/p/o` - use the nav
      // segment from the connector GET path (fallback: GraphQL field name).
      const navCollectionBase = (() => {
        const base = parentId ? stripTrailingSlash(parentId) : '';
        if (!base) return '';
        let nav = '';
        const getPath = connectArgs.http?.GET;
        if (typeof getPath === 'string') {
          const pathOnly = getPath.split('?')[0].replace(/\/+$/, '');
          const parts = pathOnly.split('/').filter(Boolean);
          const last = parts[parts.length - 1];
          if (last && !last.includes('{')) {
            nav = last;
          }
        }
        if (!nav && info?.fieldName) {
          nav = info.fieldName;
        }
        return nav ? `${base}/${nav}` : base;
      })();
      // Parent `@connect` selection may already have mapped `__typename` (baked
      // `$expand` + inline nav). Re-running `->match` on mapped objects loses
      // `@odata.type` and collapses every row to the default union member.
      // Same for `gql: Wire` remaps already applied (e.g. `userName: UserName`).
      // Still complete `_odataId` - parent ensureODataIdField does not walk nested nav.
      if (navValueAlreadyMapped(embedded, selection)) {
        return ensureODataIdField(embedded, embedded, navCollectionBase);
      }
      const extras = {
        status: 200,
        responseHeaders: new Headers(),
        vars: {
          args: args || {},
          thisValue: root,
          env: process.env as Record<string, string>,
          context: context || {},
          config: opts.config || {},
        },
      };
      // Expanded nav is a raw entity/array; `$.value { ... }` selections need a wrapper.
      let mapped: unknown;
      if (Array.isArray(embedded) && selection.includes('$.value')) {
        mapped = applySelection(selection, { value: embedded }, extras);
      } else if (Array.isArray(embedded)) {
        mapped = embedded.map(item => applySelection(selection, item, extras));
      } else {
        mapped = applySelection(selection, embedded, extras);
      }
      return ensureODataIdField(
        markSelectionApplied(mapped, selection),
        embedded,
        navCollectionBase,
      );
    }

    // Virtual connector: no http - selection may only use $args / $this / literals.
    if (!picked) {
      const selection = connectArgs.selection || '$({})';
      if (
        /\$root\b/.test(selection) ||
        /\$status\b/.test(selection) ||
        /\$response\b/.test(selection) ||
        /\$batch\b/.test(selection)
      ) {
        throw new GraphQLError(
          'Virtual connector selection cannot use $root, $status, $response, or $batch',
          { extensions: { code: 'CONNECTOR_VALIDATE' } },
        );
      }
      // `$this` / `$args` / `$config` - single expr or multi-field mapping.
      const vars = {
        args: args || {},
        thisValue: root,
        env: process.env,
        context: context || {},
        config: opts.config || {},
      };
      const trimmedSel = selection.trim();
      const isSingleVarExpr =
        /^\$((args|this|env|context|batch|config)\b|\()/.test(trimmedSel) &&
        !/^[A-Za-z_][\w]*\s*:/.test(trimmedSel) &&
        !trimmedSel.includes('\n');
      // Method chains (`$args.ref->split("/")->get(1)`) need evalPath; var-only
      // lookup would return the raw arg and ignore `->split` / `->get`.
      if (isSingleVarExpr && !trimmedSel.includes('->')) {
        return evalConnectorsVarExpr(trimmedSel, vars);
      }
      return applySelection(selection, root || {}, { vars });
    }

    // Serialize scalars (DateTime → ISO, etc.) before path/header/query interpolation -
    // same Proxy pattern as Mesh httpOperation.
    const rawArgs = args || {};
    const argsSerializeProxy = new Proxy(rawArgs, {
      get(target, argName) {
        const value = target[argName as string];
        const argDef = activeField.args?.find(arg => arg.name === String(argName));
        if (argDef) {
          return serializeArgumentsForInterpolation(value, argDef.type);
        }
        return value;
      },
    });
    // Type-level entity `$batch`: DataLoader passes representations on the root symbol.
    const entityBatchReps = readEntityBatchRepresentations(root);
    const isEntityBatch = Array.isArray(entityBatchReps);
    const vars: ConnectTemplateVars = {
      args: argsSerializeProxy as Record<string, any>,
      // Batch HTTP mappings must not see a single-entity `$this`.
      thisValue: isEntityBatch ? undefined : root,
      env: process.env,
      context: context || {},
      config: opts.config || {},
      batch: isEntityBatch ? projectBatchVar(entityBatchReps) : undefined,
    };

    const baseURL = resolveTemplate(source?.http?.baseURL || '', vars);
    // `{$this._odataId}/Nav` when `@odata.id` has a trailing slash → `…//Nav`.
    // Collapse those (keep `https://`).
    const collapseExtraSlashes = (u: string) => u.replace(/([^:])\/{2,}/g, '$1/');
    // Path templates percent-encode segment values; absolute http(s) inserts stay raw.
    // Absolute connector URLs skip baseURL join.
    // Match Mesh httpOperation (`urlJoin(base, path)`): empty base keeps relative paths
    // so test mocks like `fetch('pets/1')` keep working.
    const path = resolveTemplate(picked.path, vars, { encodeValues: true });
    let fullPath = /^https?:\/\//i.test(path)
      ? collapseExtraSlashes(path)
      : joinConnectorUrl(baseURL, path) || path;

    const resolveArg = (argName: string, value: any, opts?: { listElement?: boolean }) => {
      const argDef = activeField.args?.find(arg => arg.name === argName);
      if (!argDef || value == null || typeof value !== 'object') {
        return value;
      }
      let type = argDef.type;
      if (opts?.listElement) {
        while (isNonNullType(type)) {
          type = type.ofType;
        }
        if (isListType(type)) {
          type = type.ofType;
        }
      }
      // Unwrap @oneOf only. Upstream JSON names come from baked selections
      // (`$args.foo { "wire-name": gql_name }`), not runtime directive remaps.
      return resolveDataByUnionInputType(structuredClone(value), type, activeSchema);
    };
    fullPath = applyQueryParams(fullPath, source?.http?.queryParams, vars, resolveArg);
    fullPath = applyQueryParams(fullPath, connectArgs.http?.queryParams, vars, resolveArg);
    const requestUrlForMeta = (() => {
      try {
        const abs = /^https?:\/\//i.test(fullPath)
          ? new URL(fullPath)
          : new URL(fullPath, 'http://localhost/');
        return {
          href: fullPath,
          originPath: `${abs.origin}${abs.pathname}`,
          query: Object.fromEntries(abs.searchParams.entries()),
        };
      } catch {
        return {
          href: fullPath,
          originPath: fullPath.split('?')[0],
          query: {} as Record<string, string>,
        };
      }
    })();

    const headers: Record<string, string> = {};
    applyHeaders(headers, source?.http?.headers, vars);
    applyHeaders(headers, connectArgs.http?.headers, vars);
    // Connectors default to JSON. Subgraph SDL omits bare `Accept: application/json`;
    // still send it at runtime so content-negotiation / OpenAPI links that read
    // `$request.header.accept` keep working (lowercase key matches OAS stamp).
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept')) {
      headers.accept = 'application/json';
    }

    const method = picked.method;
    // OData dual-runtime: `Accept: …;odata.metadata=…` is a normal Connectors header
    // (Router sends it as-is). Hive additionally projects `$select` / `$expand`.
    if ((method === 'GET' || method === 'HEAD') && isODataMetadataAccept(headers) && info) {
      fullPath = appendODataSelectExpand(fullPath, info, connectArgs.selection, expandNavProps);
    }
    const requestInit: MeshFetchRequestInit = {
      method,
      headers,
    };
    if (timeout) {
      requestInit.signal = AbortSignal.timeout(timeout);
    }
    let requestBody: any;
    if (method !== 'GET' && method !== 'HEAD') {
      const contentType = Object.entries(headers).find(
        ([k]) => k.toLowerCase() === 'content-type',
      )?.[1];
      // Multipart before raw-binary: a File/Blob arg named `input` must not steal
      // the octet-stream branch when Content-Type asks for form parts.
      if (contentType?.includes('multipart/form-data')) {
        // Multipart needs the live File/Blob values from args (not JSON round-trip).
        // Honor `@connect(http.body:)` maps so OpenAPI form param names (`user-file`)
        // win over GraphQL arg names (`user_file`), and path args stay out of parts.
        delete headers['content-type'];
        delete headers['Content-Type'];
        const formData = new FormData();
        const bodySelection = connectArgs.http?.body;
        const mappedBody =
          bodySelection != null && String(bodySelection).trim() !== ''
            ? evaluateConnectBodySelection(bodySelection, vars, { schema, field })
            : undefined;
        const input =
          mappedBody && typeof mappedBody === 'object' && !Array.isArray(mappedBody)
            ? mappedBody
            : connectArgs.http?.body === '$args.input' ||
                connectArgs.http?.body?.startsWith('$args.input')
              ? rawArgs.input
              : rawArgs;
        if (input && typeof input === 'object') {
          for (const key of Object.keys(input)) {
            const inputValue = input[key];
            if (inputValue == null) continue;
            let formDataValue: Blob | string;
            if (typeof inputValue === 'object') {
              if (inputValue instanceof File) {
                formDataValue = inputValue;
              } else if (isFileUpload(inputValue)) {
                // graphql-upload: buffer the stream - `@whatwg-node/fetch` File cannot
                // arrayBuffer() a raw Node Readable (ERR_INVALID_ARG_TYPE).
                const chunks: Buffer[] = [];
                for await (const chunk of inputValue.createReadStream() as AsyncIterable<
                  Buffer | Uint8Array | string
                >) {
                  chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
                }
                formDataValue = new File([Buffer.concat(chunks)], 'file', {
                  type: inputValue.mimetype,
                });
              } else if (inputValue.name && inputValue instanceof Blob) {
                formDataValue = new File([inputValue], (inputValue as File).name, {
                  type: inputValue.type,
                });
              } else if (typeof inputValue.arrayBuffer === 'function') {
                const arrayBuffer = await inputValue.arrayBuffer();
                formDataValue = inputValue.name
                  ? new File([arrayBuffer], inputValue.name, { type: inputValue.type })
                  : new Blob([arrayBuffer], { type: inputValue.type });
              } else {
                formDataValue = JSON.stringify(inputValue);
              }
            } else {
              formDataValue = String(inputValue);
            }
            formData.append(String(key), formDataValue as any);
          }
        }
        requestBody = formData;
        requestInit.body = formData;
      } else {
        // Raw binary upload: stream/Blob/Buffer value or non-structured Content-Type.
        // Checked after multipart so a File arg named `input` does not steal form posts.
        const binaryUpload = rawArgs.input !== undefined ? await rawArgs.input : undefined;
        if (isRawBinaryConnectBody(binaryUpload, contentType)) {
          if (isFileUpload(binaryUpload)) {
            requestInit.body = binaryUpload.createReadStream() as any;
            const hasContentType = Object.keys(headers).some(
              k => k.toLowerCase() === 'content-type',
            );
            if (!hasContentType) {
              headers['content-type'] = binaryUpload.mimetype;
            }
          } else {
            requestInit.body = binaryUpload;
          }
          requestBody = requestInit.body;
        } else if (isXmlContentType(contentType)) {
          // Mesh-specific: JSONSelection → FXP object → XML (SOAP is just document shape).
          const bodyValue = evaluateConnectBodySelection(connectArgs.http?.body, vars, {
            schema,
            field,
          });
          if (bodyValue !== undefined) {
            requestBody = jsObjectToXml(bodyValue);
            requestInit.body = requestBody;
          }
        } else {
          const bodyJson = buildBody(connectArgs.http?.body, vars, {
            schema,
            field,
            odataOpenTypes: isODataMetadataAccept(headers),
          });
          if (bodyJson != null) {
            if (contentType?.includes('application/x-www-form-urlencoded')) {
              try {
                requestBody = qsStringify(JSON.parse(bodyJson), {
                  ...defaultQsOptions,
                  ...queryStringOptions,
                });
              } catch {
                requestBody = bodyJson;
              }
            } else if (contentType?.startsWith('text/')) {
              // text/plain (and other text/*): send the raw scalar, not a JSON-encoded string
              // (text/xml is handled above via isXmlContentType).
              try {
                const parsed = JSON.parse(bodyJson);
                requestBody = typeof parsed === 'string' ? parsed : bodyJson;
              } catch {
                requestBody = bodyJson;
              }
            } else {
              requestBody = bodyJson;
              if (!contentType) {
                headers['content-type'] = 'application/json';
              }
            }
            requestInit.body = requestBody;
          }
        }
      }
    }

    const fetchFn: MeshFetch = odataBatchFetch
      ? (odataBatchFetch as MeshFetch)
      : context?.fetch || opts.globalFetch || defaultFetch;
    const operationLogger =
      log.child?.({ operation: `${info.parentType.name}.${info.fieldName}` }) || log;
    operationLogger.debug?.(`Connect ${method} ${fullPath}`);

    const response = await fetchFn(fullPath, requestInit, context, info as any);
    const returnNamedGraphQLType = getNamedType(field.type);
    let responseData: any;
    const responseHeaderMap = getHeadersObj(response.headers);
    const selectionExtras: ConnectSelectionExtras = {
      status: response.status,
      responseHeaders: response.headers,
      vars: {
        args: vars.args,
        thisValue: vars.thisValue,
        env: vars.env as Record<string, string>,
        context: vars.context,
        config: vars.config || {},
        batch: vars.batch,
      },
    };
    // Mesh OpenAPI status unions put `$status` in selection; treat as success so mapping runs.
    const handlesStatus = connectArgs.selection?.includes('$status');
    const serviceName =
      connectArgs.source ||
      source?.name ||
      (schema.extensions as any)?.apolloServiceName ||
      'connectors';
    const connectorCoordinate = `${serviceName}:${info.parentType.name}.${info.fieldName}@connect[0]`;

    const buildConnectorError = (body: any, parseError?: unknown) => {
      const errorsConfig = connectArgs.errors || source?.errors || source?.http?.errors;
      const customMessage = evalMappingExpression(errorsConfig?.message, body, selectionExtras);
      const customExtensionsRaw = evalMappingExpression(
        errorsConfig?.extensions,
        body,
        selectionExtras,
      );
      const mappedExtensions =
        customExtensionsRaw &&
        typeof customExtensionsRaw === 'object' &&
        !Array.isArray(customExtensionsRaw)
          ? (customExtensionsRaw as Record<string, unknown>)
          : {};
      const mappedConnector = mappedExtensions.connector;
      // Match httpOperation: expose the unresolved path template (Mesh `{args.x}` form).
      const pathForMessage = picked.path.replace(/\{\$/g, '{');
      const defaultMessage = `Upstream HTTP Error: ${response.status}, Could not invoke operation ${method} ${pathForMessage}`;
      // Spread mapped `@connect(errors.extensions:)` first, then overwrite Mesh
      // defaults. Do not invent `http.status` here - Yoga would promote it to the
      // gateway HTTP status - but keep it if the mapping set it explicitly.
      return new GraphQLError(
        typeof customMessage === 'string' && customMessage.length ? customMessage : defaultMessage,
        {
          extensions: {
            ...mappedExtensions,
            connector: {
              coordinate: connectorCoordinate,
              ...(mappedConnector &&
              typeof mappedConnector === 'object' &&
              !Array.isArray(mappedConnector)
                ? (mappedConnector as Record<string, unknown>)
                : {}),
            },
            code: mappedExtensions.code ?? 'CONNECTOR_FETCH',
            serviceName: mappedExtensions.serviceName ?? serviceName,
            // Mesh OpenAPI tests still assert extensions.request.url
            request: {
              url: requestUrlForMeta.href,
              method,
            },
            response: {
              status: response.status,
              statusText: response.statusText,
              headers: getHeadersObj(response.headers),
              body,
            },
            ...(parseError ? { originalError: parseError } : {}),
          },
        },
      );
    };

    const evaluateIsSuccess = (body: any): boolean => {
      const isSuccessExpr = connectArgs.isSuccess ?? source?.isSuccess ?? source?.http?.isSuccess;
      if (isSuccessExpr != null && String(isSuccessExpr).trim() !== '') {
        return Boolean(evalMappingExpression(String(isSuccessExpr), body, selectionExtras));
      }
      if (handlesStatus) {
        return true;
      }
      return response.status.toString().startsWith('2');
    };

    // Apollo Connectors non-JSON response mapping:
    // - blank → `$` null (Mesh keeps legacy empty scalar/object for empty bodies)
    // - text/plain → `$` is the literal string
    // - other (image/png, text/html, …) → `$` is null (do not UTF-8-decode binary)
    // - JSON-like / missing Content-Type → parse as JSON
    // Mesh additionally keeps XML (`text/xml`, `+xml`, …) for SOAP/OData.
    const responseContentType = response.headers.get('content-type');
    const responseMime = responseContentType?.split(';')[0]?.trim().toLowerCase() || '';
    const isJsonLikeResponse = !responseMime || responseMime.includes('json');
    const isPlainTextResponse = responseMime === 'text/plain';
    const isXmlResponse = isXmlContentType(responseContentType);

    if (!isJsonLikeResponse && !isPlainTextResponse && !isXmlResponse) {
      // Drain without `response.text()` so binary bodies stay binary-safe.
      // Empty unsupported MIME (e.g. 204 + text/html) keeps legacy scalar `""` /
      // object `{}` so `String!` connectors do not null-error; nonempty PNG → null.
      // Propagate read failures - only treat a successful 0-byte drain as empty.
      const drained = await response.arrayBuffer();
      if (drained.byteLength === 0) {
        responseData = isScalarType(returnNamedGraphQLType) ? '' : {};
      } else {
        responseData = null;
      }
    } else {
      const text = await response.text();
      if (!text) {
        // Preserve legacy Mesh behavior for empty / 204 responses (e.g. String fields → "")
        responseData = isScalarType(returnNamedGraphQLType) ? '' : {};
      } else if (isXmlResponse) {
        try {
          responseData = xmlToJsObject(text);
        } catch (error) {
          if (isScalarType(returnNamedGraphQLType)) {
            responseData = text;
          } else {
            throw buildConnectorError(text, error);
          }
        }
      } else if (isPlainTextResponse) {
        // Node `new Response(string)` defaults to `text/plain;charset=UTF-8` even when
        // Content-Type was omitted - sniff `<?xml` before treating as Apollo plain text.
        if (looksLikeXml(text)) {
          try {
            responseData = xmlToJsObject(text);
          } catch (xmlError) {
            if (isScalarType(returnNamedGraphQLType)) {
              responseData = text;
            } else {
              throw buildConnectorError(text, xmlError);
            }
          }
        } else {
          // Apollo: `$` is the literal response text (do not JSON.parse).
          responseData = text;
        }
      } else {
        try {
          responseData = JSON.parse(text);
        } catch (error) {
          // Some SOAP/XML servers omit Content-Type; fall back when the body looks like XML.
          if (looksLikeXml(text)) {
            try {
              responseData = xmlToJsObject(text);
            } catch (xmlError) {
              if (isScalarType(returnNamedGraphQLType)) {
                responseData = text;
              } else {
                throw buildConnectorError(text, xmlError);
              }
            }
          } else if (isScalarType(returnNamedGraphQLType)) {
            responseData = text;
          } else if (response.status === 204 || (response.status === 200 && text === '')) {
            responseData = {};
          } else if (!evaluateIsSuccess(text)) {
            throw buildConnectorError(text, error);
          } else if (
            response.status.toString().startsWith('2') &&
            !isScalarType(returnNamedGraphQLType)
          ) {
            // Successful status but non-JSON body for object/list fields - still a fetch failure.
            throw buildConnectorError(text, error);
          } else {
            responseData = text;
          }
        }
      }
    }

    if (!evaluateIsSuccess(responseData)) {
      throw buildConnectorError(responseData);
    }

    const selectionText = connectArgs.selection || '$';
    let selected = markSelectionApplied(
      applySelection(selectionText, responseData, selectionExtras),
      selectionText,
    );
    // Normalize after selection so mappings like `$.products { id }` (object → array) work.
    // Do not wrap a null/undefined selection as `[null]` - GraphQL list fields stay null.
    // Entity `$batch` must keep the full list for key-based rematch (do not take `[0]`).
    const isListReturnType = isListTypeOrNonNullListType(field.type);
    if (isEntityBatch) {
      if (selected == null) {
        selected = [];
      } else if (!Array.isArray(selected)) {
        selected = [selected];
      }
    } else if (isListReturnType && selected != null && !Array.isArray(selected)) {
      selected = [selected];
    } else if (!isListReturnType && Array.isArray(selected)) {
      selected = selected[0];
    }
    // OData only: keep `@odata.*` and fill `_odataId` when metadata=minimal omits id.
    if (isODataMetadataAccept(headers)) {
      selected = preserveODataEntityMetadata(selected, responseData);
      selected = ensureODataIdField(selected, responseData, requestUrlForMeta.originPath);
      // Re-attach `$expand`ed nav so child `@connect` can prefer embedded (expandNavProps).
      // Raw attach skips keys already present from selection (those stay marked).
      if (expandNavProps && info) {
        selected = attachExpandedNavFromRaw(selected, responseData, info, expandNavProps);
      }
    }
    // Scalar / enum returns: unwrap attributed XML leaves, then coerce by type
    // so ID/String keep lexical text (`true`, `00123`). List returns coerce each
    // item - connector resolvers skip installXmlListPluralization.
    if (isScalarType(returnNamedGraphQLType) || isEnumType(returnNamedGraphQLType)) {
      const leafName = returnNamedGraphQLType.name;
      if (isListReturnType && Array.isArray(selected)) {
        selected = selected.map(item =>
          coerceXmlLeafForGraphQLType(unwrapXmlScalarLeaf(item), leafName),
        );
      } else if (!isListReturnType) {
        selected = coerceXmlLeafForGraphQLType(unwrapXmlScalarLeaf(selected), leafName);
      }
    }
    // Fill Mesh-only `_response` fields Apollo selection cannot express.
    selected = fillExposeResponseMetadata(selected, {
      url: requestUrlForMeta.originPath,
      method,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaderMap,
      body: responseData,
    });
    // Inherit parent `$request.path` so nested OpenAPI links keep the same path
    // args as the request that produced the parent (Mesh linkResolver semantics).
    const pathArgs: Record<string, any> = { ...args };
    const parentPath = root?.$request?.path;
    if (parentPath && typeof parentPath === 'object') {
      // Include Proxy-only keys (pathless resources expose path params via object fallback).
      for (const rawKey of Object.keys(parentPath)) {
        const key = String(rawKey);
        if (key.startsWith('$')) continue;
        const value = parentPath[key];
        if (pathArgs[key] == null && value != null && typeof value !== 'object') {
          pathArgs[key] = value;
        }
      }
    }
    return attachResponseMetadata(selected, {
      // Mesh `$url` historically excluded the query string (path/base only).
      url: requestUrlForMeta.originPath,
      method,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaderMap,
      requestHeaders: headers,
      args: pathArgs,
      requestBody,
      responseData,
      query: requestUrlForMeta.query,
    });
  };
}

/**
 * Complete Mesh `exposeResponseMetadata` `_response` after Apollo-portable selection
 * (`method: $("GET") status: $status body: $`). Adds url / statusText / headers map.
 */
function fillExposeResponseMetadata(
  selected: any,
  meta: {
    url: string;
    method: string;
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: any;
  },
): any {
  const fill = (obj: any) => {
    if (obj == null || typeof obj !== 'object' || Array.isArray(obj)) {
      return obj;
    }
    if (
      obj._response == null ||
      typeof obj._response !== 'object' ||
      Array.isArray(obj._response)
    ) {
      return obj;
    }
    obj._response = {
      ...obj._response,
      url: meta.url,
      method: obj._response.method ?? meta.method,
      status: obj._response.status ?? meta.status,
      statusText: meta.statusText,
      headers: meta.headers,
      body: obj._response.body ?? meta.body,
    };
    return obj;
  };
  if (Array.isArray(selected)) {
    return selected.map(fill);
  }
  return fill(selected);
}

/**
 * Attach Mesh-compatible `$url` / `$request` / `$response` metadata used by link
 * interpolations. Hidden from enumerations / JSON. `_response` for
 * `exposeResponseMetadata` is baked into `@connect(selection:)` instead.
 */
function attachResponseMetadata(
  selected: any,
  meta: {
    url: string;
    method: string;
    status: number;
    statusText: string;
    headers: Record<string, string>;
    requestHeaders: Record<string, string>;
    args: Record<string, any>;
    requestBody?: any;
    responseData: any;
    query?: Record<string, string>;
  },
): any {
  const pathWithObjectFallback = (obj: any) => {
    const args = meta.args || {};
    const read = (prop: string) => args[prop] ?? args.input?.[prop] ?? obj?.[prop];
    return new Proxy(args, {
      get(_, prop) {
        if (typeof prop !== 'string') return undefined;
        return read(prop);
      },
      has(_, prop) {
        if (typeof prop !== 'string') return false;
        return (
          prop in args || (args.input != null && prop in args.input) || (obj != null && prop in obj)
        );
      },
      // So Object.keys / inheritance see pathless fallbacks like `username` on the resource.
      ownKeys(): Array<string | symbol> {
        const keys = new Set<string>();
        for (const rawKey of Object.keys(args)) {
          keys.add(String(rawKey));
        }
        if (args.input && typeof args.input === 'object') {
          for (const rawKey of Object.keys(args.input)) {
            keys.add(String(rawKey));
          }
        }
        if (obj && typeof obj === 'object') {
          for (const rawKey of Object.keys(obj)) {
            const key = String(rawKey);
            if (key.startsWith('$')) continue;
            const value = obj[key];
            // Only scalar-ish fields are meaningful as path params
            if (value == null || typeof value === 'object') continue;
            keys.add(key);
          }
        }
        return Array.from(keys);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (!(prop in target) && read(prop) === undefined) return undefined;
        return {
          enumerable: true,
          configurable: true,
          writable: false,
          value: read(prop),
        };
      },
    });
  };

  const decorate = (obj: any) => {
    if (obj == null || typeof obj !== 'object') {
      return obj;
    }
    // Never mutate the selection result in place. Selections can resolve to
    // transport-owned `$config` (or nested config objects) reused across
    // requests; defining non-configurable `$url`/… getters on them throws
    // TypeError on the second call and leaves stale request metadata behind.
    const target = Array.isArray(obj) ? obj.slice() : { ...obj };
    const requestQuery = meta.query || {};
    // Object.defineProperties defaults enumerable:false - keep Mesh `$…` metadata
    // off JSON / Object.keys (OpenAPI "arbitrary JSON" / no _openAPIToGraphQL).
    Object.defineProperties(target, {
      $url: {
        get() {
          return meta.url;
        },
      },
      $method: {
        get() {
          return meta.method;
        },
      },
      $statusCode: {
        get() {
          return meta.status;
        },
      },
      $statusText: {
        get() {
          return meta.statusText;
        },
      },
      $headers: {
        get() {
          return meta.requestHeaders;
        },
      },
      $request: {
        get() {
          return {
            query: requestQuery,
            // Pathless OpenAPI links use `$request.path.username` where username
            // lives on the parent resource object, not the list query args.
            path: pathWithObjectFallback(target),
            header: meta.requestHeaders,
            body: meta.requestBody ?? meta.args?.input,
          };
        },
      },
      $response: {
        get() {
          return {
            header: meta.headers,
            body: meta.responseData,
            query: requestQuery,
            path: pathWithObjectFallback(target),
          };
        },
      },
    });
    return target;
  };
  if (Array.isArray(selected)) {
    return selected.map(decorate);
  }
  return decorate(selected);
}

export function processConnectDirectives(
  schema: GraphQLSchema,
  opts: ConnectFieldResolverOptions = {},
) {
  const odata = opts.odata;
  const batchMode = odata?.batch;
  const batchEndpoint = (() => {
    const sources = getSourceMap(schema);
    for (const source of sources.values()) {
      if (typeof source?.http?.baseURL === 'string') {
        return source.http.baseURL;
      }
    }
    return undefined;
  })();
  // Single factory for the whole schema - per-field factories would not coalesce.
  const batchFetch =
    odata?.batchFetch ||
    (batchMode && batchMode !== 'none' && batchEndpoint
      ? createODataBatchFetch({
          fetchFn: (url, init, ctx, inf) =>
            (ctx?.fetch || opts.globalFetch || defaultFetch)(url, init, ctx, inf) as any,
          endpoint: batchEndpoint,
          batchMode,
          securityHeaderNames: odata?.securityHeaderNames,
        })
      : undefined);
  const fieldOpts: ConnectFieldResolverOptions = {
    ...opts,
    odata: odata || batchFetch ? { ...odata, batchFetch } : undefined,
  };

  const queryType = schema.getQueryType();
  const typeMap = schema.getTypeMap();
  for (const typeName in typeMap) {
    const type = typeMap[typeName];
    // Type-level `@connect` / `@join__directive(name: "connect")` → resolveReference.
    const typeDirectives = getConnectArgsFromNode(type as any);
    if (typeDirectives?.length) {
      // Reprocess pass: keep an already-wired resolveReference (wrapper / first pass).
      const skipTypeConnect =
        fieldOpts.preserveExistingFieldResolvers && getTypeResolveReference(type);
      if (!skipTypeConnect) {
        const connectArgs = typeDirectives[0];
        validateConnectEntityBatchArgs(connectArgs, `type ${typeName}`, { onType: true });
        const syntheticField = {
          name: '__resolveReference',
          type: type as any,
          args: [],
          extensions: {},
        } as unknown as GraphQLField<any, any>;
        addConnectFieldResolver(schema, syntheticField, connectArgs, fieldOpts, typeName);
        const resolve = syntheticField.resolve;
        if (resolve) {
          if (isConnectEntityBatchConnector(connectArgs)) {
            const keyPaths = collectConnectBatchKeyPaths(connectArgs);
            const maxSize =
              typeof connectArgs.batch?.maxSize === 'number'
                ? connectArgs.batch.maxSize
                : undefined;
            const idKeyPaths = isObjectType(type)
              ? collectIdKeyPaths(type, keyPaths)
              : new Set<string>();
            setTypeResolveReference(
              type,
              createEntityBatchResolveReference({
                resolve: (root, args, context, info) => resolve(root, args, context, info),
                keyPaths,
                idKeyPaths,
                maxSize,
              }),
            );
          } else {
            setTypeResolveReference(type, (reference, context, info) =>
              resolve(reference, {}, context, info),
            );
          }
        }
      }
    }
    if (!('getFields' in type)) continue;
    const fields = type.getFields();
    for (const fieldName in fields) {
      const field = fields[fieldName];
      const directives = getConnectArgsFromNode(field as any);
      if (!directives?.length) continue;
      // Keep wrapSchema / rename proxies - only wire fields that still lack a resolver
      // (typically fields added via `additionalTypeDefs` after the first pass).
      if (
        fieldOpts.preserveExistingFieldResolvers &&
        typeof (field as GraphQLField<any, any>).resolve === 'function'
      ) {
        continue;
      }
      // First connect wins for execution (repeatable for schema merge cases)
      const connectArgs = directives[0];
      validateConnectEntityBatchArgs(connectArgs, `${typeName}.${fieldName}`, {
        onType: false,
      });
      addConnectFieldResolver(
        schema,
        field as GraphQLField<any, any>,
        connectArgs,
        fieldOpts,
        typeName,
      );
      // Query `@connect(entity: true)` → type.resolveReference (Federation `_entities`).
      // OpenAPI status unions (`user_response = User | user_404_response`) keep
      // `entity: true` on the Query field; wire `@key` object members (not only a
      // direct object return type) so `_entities` can fill User.name etc.
      if (connectArgs.entity && type === queryType) {
        const entityField = field as GraphQLField<any, any>;
        for (const returnType of getConnectEntityReturnTypes(field.type)) {
          if (getTypeResolveReference(returnType)) {
            continue;
          }
          setTypeResolveReference(returnType, (reference, context, info) => {
            const args: Record<string, any> = {};
            for (const arg of entityField.args) {
              args[arg.name] = reference?.[arg.name];
            }
            return entityField.resolve?.(null, args, context, info);
          });
        }
      }
    }
  }
  // Hive stitches `@key` entities via `Query._entities`. Apollo Router uses `@connect`
  // natively and never calls this field - but without it Hive needed Mesh `@merge`.
  // Bare-only resolveReference must land in extensions before mapSchema rebuilds types.
  promoteBareResolveReferencesToExtensions(schema);
  schema = ensureFederationEntitiesField(schema);
  // mapSchema inside installQueryField drops the non-config resolveReference mirror.
  remirrorTypeResolveReferences(schema);
  // Same-subgraph Connectors stubs (`customer: { id: customerId }`) leave a partial
  // object in Hive - unlike Router, the gateway won't auto `_entities` for missing
  // fields on that object. Fill them via `resolveReference` when a field is absent.
  hydrateEntityStubFieldResolvers(schema);
  return schema;
}

const MESH_ENTITY_FILL = Symbol.for('mesh.connectors.entityFill');

/**
 * For types with `resolveReference`, resolve missing fields by fetching the entity
 * once per parent object (deduped). Lets Hive honor entity stubs the way Router does.
 */
function hydrateEntityStubFieldResolvers(schema: GraphQLSchema) {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith('__')) {
      continue;
    }
    const resolveReference = getTypeResolveReference(type);
    if (!resolveReference) {
      continue;
    }
    const fields = type.getFields();
    for (const fieldName of Object.keys(fields)) {
      const field = fields[fieldName] as GraphQLField<any, any>;
      if (typeof field.resolve === 'function') {
        continue;
      }
      field.resolve = (parent, _args, context, info) => {
        if (parent == null || typeof parent !== 'object') {
          return parent?.[fieldName];
        }
        if (Object.prototype.hasOwnProperty.call(parent, fieldName)) {
          return parent[fieldName];
        }
        let fill = (parent as any)[MESH_ENTITY_FILL];
        if (!fill) {
          // fakePromise: sync resolveReference avoids an extra microtask tick.
          fill = fakePromise(resolveReference(parent, context, info)).then((full: any) => {
            if (full && typeof full === 'object') {
              Object.assign(parent, full);
            }
            return parent;
          });
          (parent as any)[MESH_ENTITY_FILL] = fill;
        }
        return fakePromise(fill).then(() => parent[fieldName]);
      };
    }
  }
}

/**
 * Add / repair Federation `Query._entities`.
 *
 * Dispatch is `@apollo/subgraph`'s `entitiesResolver` (same as the legacy federation
 * transform) - we only own the Connectors → `resolveReference` wiring and the Hive
 * bare-field repair. `@apollo/subgraph` >= 2.15 no longer exports `_Any` / `_Entity`,
 * so those GraphQL types stay local when we have to create the field from scratch.
 *
 * Hive Gateway extracts subgraph schemas from the supergraph SDL - those already
 * carry a bare `Query._entities` for `@key` types, with no resolver. Skipping when
 * the field exists left defaultFieldResolver returning null →
 * `Cannot return null for non-nullable field Query._entities` (DOWNSTREAM_SERVICE_ERROR)
 * whenever Hive planned `_entities` against a Connectors REST subgraph (e.g. OData
 * owner + GraphQL/Connectors stub). Always install the resolveReference dispatcher.
 */
function ensureFederationEntitiesField(schema: GraphQLSchema): GraphQLSchema {
  const queryType = schema.getQueryType();
  if (!queryType) {
    return schema;
  }
  const entityTypes = Object.values(schema.getTypeMap()).filter(
    (t): t is GraphQLObjectType =>
      isObjectType(t) && !t.name.startsWith('__') && !!getTypeResolveReference(t),
  );
  if (!entityTypes.length) {
    return schema;
  }

  const typeMap = schema.getTypeMap() as Record<string, any>;
  let anyType = typeMap._Any as GraphQLScalarType | undefined;
  if (!anyType) {
    // Federation `_Any` - representations arrive as variables (parseValue), not literals.
    anyType = new GraphQLScalarType({
      name: '_Any',
      serialize: value => value,
      parseValue: value => value,
    });
    typeMap._Any = anyType;
  }

  let entityUnion = typeMap._Entity as GraphQLUnionType | undefined;
  if (!entityUnion) {
    entityUnion = new GraphQLUnionType({
      name: '_Entity',
      types: entityTypes,
      resolveType(obj) {
        return obj?.__typename || undefined;
      },
    });
    typeMap._Entity = entityUnion;
  }

  const entitiesResolve = (
    _root: unknown,
    args: { representations?: unknown },
    context: any,
    info: GraphQLResolveInfo,
  ) => {
    const representations = args?.representations;
    if (!Array.isArray(representations)) {
      return [];
    }
    return entitiesResolver({ representations, context, info });
  };

  return installQueryField(schema, '_entities', {
    description: 'Federation entity resolver for Connectors REST transport (Hive `_entities` path)',
    type: new GraphQLNonNull(new GraphQLList(entityUnion)),
    args: {
      representations: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(anyType))),
        // GraphQL 17 requires `default`; GraphQL 16 only knows `defaultValue`.
        default: undefined,
        extensions: Object.create(null),
      } as any,
    },
    resolve: entitiesResolve,
    extensions: Object.create(null),
  });
}
