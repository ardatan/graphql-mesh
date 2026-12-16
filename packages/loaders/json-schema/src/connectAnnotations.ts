import {
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  type GraphQLArgument,
  type GraphQLEnumType,
  type GraphQLInputType,
  type GraphQLNamedOutputType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLUnionType,
} from 'graphql';
import type { JSONSchemaObject } from 'json-machete';
import { type Logger } from '@graphql-hive/logger';
import {
  formatEntityStubSelection,
  inferEntityRefFromParentFkNames,
} from '@graphql-mesh/fusion-composition';
import { toConnectPathTemplate as sharedToConnectPathTemplate } from '@graphql-mesh/string-interpolation';
import {
  CONNECT_LINK_URL,
  ConnectDirective,
  ConnectHTTPInput,
  ConnectorErrorsInput,
  HTTPHeaderMappingInput,
  LinkDirective,
  SourceDirective,
  SourceHTTPInput,
} from '@graphql-mesh/transport-connect';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { MESH_CONNECT_CYCLE_WRAPPER_EXT } from './breakDirectConnectCycles.js';
import { getMeshEntityKeyFields, getMeshEntityRef, isMeshEntityType } from './entityRefs.js';
import type {
  ConnectSelectionOptions,
  ConnectSelectionOverLimit,
  JSONSchemaHTTPJSONOperationConfig,
  JSONSchemaOperationConfig,
} from './types.js';

export type { ConnectSelectionOptions, ConnectSelectionOverLimit };

export {
  CONNECT_LINK_URL,
  ConnectDirective,
  ConnectorErrorsInput,
  ConnectHTTPInput,
  HTTPHeaderMappingInput,
  LinkDirective,
  SourceDirective,
  SourceHTTPInput,
};

export interface ResolvedConnectSelectionLimit {
  maxLength: number;
  softDepth: number;
  overLimit: ConnectSelectionOverLimit;
  /** Optional logger for Router/Hive policy warnings. */
  log?: Logger;
  /** Collect passthrough types; flushed once per schema load. */
  warnedPassthrough?: Set<string>;
  /**
   * Mutable visit counter for one root `buildSelectionForType` call.
   * Cleared at each depth-0 entry (and by callers sharing a limit). Caps Stripe-scale blowups.
   */
  passthroughVisits?: number;
  /** Max type visits per root build before forcing `$` passthrough. */
  passthroughVisitBudget: number;
  /**
   * Set when a nested expand hit `passthroughVisitBudget`. Distinguishes
   * mid-type truncate (needs leavesOnly rebuild) from cycle-only omission
   * (keep the original sibling expansion). Cleared with `passthroughVisits`
   * at each depth-0 entry so a prior exhausted op cannot force a later rebuild.
   */
  visitBudgetExhausted?: boolean;
}

const DEFAULT_CONNECT_SELECTION_MAX_LENGTH = 12_000;
const DEFAULT_CONNECT_SELECTION_SOFT_DEPTH = 2;
/** Stop expanding after this many type visits (Hive `$` is fine; Router needs leavesOnly). */
const DEFAULT_PASSTHROUGH_VISIT_BUDGET = 250;

export const CONNECT_SELECTION_PASSTHROUGH_ROUTER_WARNING = `connect(selection: "$") was used because the response mapping could not be fully expanded under connectSelection limits. Hive Gateway will pass through the raw JSON. Apollo Router requires explicit scalar leaf mappings for object types - set connectSelection: { overLimit: "leavesOnly" } (and/or raise maxLength) or model foreign keys as entity stubs to run this subgraph on Router.`;

/**
 * Resolve programmatic `connectSelection` limit options with defaults.
 * `maxLength: 0` → no limit; `softDepth: -1` → no soft-depth leaves switch.
 * Default `overLimit` is `passthrough` (Hive-correct). Use `leavesOnly` for Router.
 */
export function resolveConnectSelectionLimit(
  input?: ConnectSelectionOptions | null,
  log?: Logger,
): ResolvedConnectSelectionLimit {
  const maxLength =
    input?.maxLength === 0
      ? Number.POSITIVE_INFINITY
      : (input?.maxLength ?? DEFAULT_CONNECT_SELECTION_MAX_LENGTH);
  const softDepth =
    input?.softDepth === -1
      ? Number.POSITIVE_INFINITY
      : (input?.softDepth ?? DEFAULT_CONNECT_SELECTION_SOFT_DEPTH);
  return {
    maxLength,
    softDepth,
    overLimit: input?.overLimit ?? 'passthrough',
    log,
    passthroughVisitBudget: DEFAULT_PASSTHROUGH_VISIT_BUDGET,
  };
}

/**
 * Record a type that fell back to `$` passthrough. Call
 * {@link flushConnectSelectionPassthroughWarnings} once per schema load.
 */
export function warnConnectSelectionPassthrough(
  limit: ResolvedConnectSelectionLimit,
  typeName: string,
): void {
  limit.warnedPassthrough ??= new Set();
  limit.warnedPassthrough.add(typeName);
}

const PASSTHROUGH_WARN_PREVIEW = 3;
const PASSTHROUGH_WARN_NAME_MAX = 80;

function formatPassthroughTypeName(typeName: string): string {
  if (typeName.length <= PASSTHROUGH_WARN_NAME_MAX) {
    return typeName;
  }
  return `${typeName.slice(0, PASSTHROUGH_WARN_NAME_MAX - 1)}…`;
}

/** Emit one aggregated passthrough warning for the schema (avoids Stripe-scale spam). */
export function flushConnectSelectionPassthroughWarnings(
  limit: ResolvedConnectSelectionLimit,
): void {
  const types = limit.warnedPassthrough;
  if (!limit.log || !types?.size) {
    return;
  }
  const names = [...types];
  const preview = names
    .slice(0, PASSTHROUGH_WARN_PREVIEW)
    .map(formatPassthroughTypeName)
    .join(', ');
  const overflow = names.length - PASSTHROUGH_WARN_PREVIEW;
  const more = overflow > 0 ? ` --- more --- (+${overflow})` : '';
  limit.log.warn(
    `${CONNECT_SELECTION_PASSTHROUGH_ROUTER_WARNING} (${names.length} type(s): ${preview}${more})`,
  );
  types.clear();
}

/**
 * Mesh path templates use `{args.foo}`; Connectors use `{$args.foo}`.
 * Re-export shared helper so existing `@omnigraph/json-schema` callers keep working.
 */
export function toConnectPathTemplate(path: string | undefined | null): string {
  return sharedToConnectPathTemplate(path);
}

/**
 * Promote a whole-string dotted header template to Connect `from:`.
 * Linear scan (no greedy regex): only a single unmodified
 * `{$context.headers.X}` / `{$request.headers.X}` body is accepted.
 * A `#` JSON Pointer suffix stays a `value:` template.
 */
export function tryPromoteIncomingHeaderFromTemplate(interpolated: string): string | undefined {
  const prefixes = ['{$context.headers.', '{$request.headers.'] as const;
  for (const prefix of prefixes) {
    if (!interpolated.startsWith(prefix) || !interpolated.endsWith('}')) {
      continue;
    }
    const name = interpolated.slice(prefix.length, -1);
    if (
      name.length === 0 ||
      // Padded names (`authorization `) must stay `value:` so shared interpolation
      // can trim; Connect `from:` would look up the padded name and miss.
      name !== name.trim() ||
      /\s/.test(name) ||
      name.includes('[') ||
      name.includes(']') ||
      name.includes('{') ||
      name.includes('}') ||
      name.includes(':') ||
      name.includes('|') ||
      name.includes('->') ||
      // Fallback operators must stay `value:` templates (Connect `from:` is a
      // plain header name lookup and would not evaluate `??` / `?!`).
      name.includes('??') ||
      name.includes('?!') ||
      // `#/0` is a JSON Pointer suffix, not part of the header name.
      name.includes('#')
    ) {
      continue;
    }
    return name;
  }
  return undefined;
}

/**
 * Read GraphQL-name → JSON-value remaps from `@enum` (or enum `.value` ≠ `.name`).
 * Used to emit Apollo `$args.x->match(...)` so Router remaps without Mesh `@enum`.
 */
export function getEnumNameToJsonRemap(enumType: GraphQLEnumType): Array<[string, unknown]> {
  const pairs: Array<[string, unknown]> = [];
  for (const ev of enumType.getValues()) {
    // Prefer getDirectiveExtensions (AST + extensions); fallback for partial configs.
    const fromDirs = getDirectiveExtensions(ev)?.enum?.[0]?.value;
    const fromExt = fromDirs ?? (ev.extensions as any)?.directives?.enum?.[0]?.value;
    const fromAst = ev.astNode?.directives
      ?.find(d => d.name.value === 'enum')
      ?.arguments?.find(a => a.name.value === 'value');
    let jsonValue: unknown = ev.value;
    if (typeof fromExt === 'string') {
      try {
        jsonValue = JSON.parse(fromExt);
      } catch {
        jsonValue = fromExt;
      }
    } else if (fromExt != null && typeof fromExt !== 'string') {
      jsonValue = fromExt;
    } else if (fromAst && 'value' in fromAst.value) {
      const raw = (fromAst.value as any).value;
      try {
        jsonValue = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        jsonValue = raw;
      }
    }
    if (jsonValue != null && String(jsonValue) !== ev.name) {
      pairs.push([ev.name, jsonValue]);
    }
  }
  return pairs;
}

/**
 * `$args.foo` -> `$args.foo->match(["GQL", json], ..., [@, $args.foo])` when remapped.
 * Path/header templates keep `[@, $args.foo]` so a missing arg still re-reads the path.
 */
export function wrapArgExprWithEnumMatch(argExpr: string, enumType: GraphQLEnumType): string {
  const pairs = getEnumNameToJsonRemap(enumType);
  if (!pairs.length) {
    return argExpr;
  }
  // Use JSON literals (not `$()`) so path/header templates can eval `->match` after
  // global `$("...")` literal expansion in `resolveTemplate`.
  const arms = pairs
    .map(([gql, json]) => `[${JSON.stringify(gql)}, ${JSON.stringify(json)}]`)
    .join(', ');
  return `${argExpr}->match(${arms}, [@, ${argExpr}])`;
}

/**
 * Body / relative field expr: GraphQL enum name to JSON value via `->match`.
 * Fallback is `[@, @]` (passthrough). A bare field name fallback is a string literal.
 */
export function wrapBodyFieldExprWithEnumMatch(
  fieldExpr: string,
  enumType: GraphQLEnumType,
  listDepthOrIsList: number | boolean = 0,
): string {
  const pairs = getEnumNameToJsonRemap(enumType);
  if (!pairs.length) {
    return fieldExpr;
  }
  const arms = pairs
    .map(([gql, json]) => `[${JSON.stringify(gql)}, ${JSON.stringify(json)}]`)
    .join(', ');
  const listDepth =
    typeof listDepthOrIsList === 'boolean'
      ? listDepthOrIsList
        ? 1
        : 0
      : Math.max(0, listDepthOrIsList);
  if (listDepth <= 0) {
    return `${fieldExpr}->match(${arms}, [@, @])`;
  }
  // One `->map` per list wrapper so `[[Terms]]` stays nested after remap.
  let inner = `@->match(${arms}, [@, @])`;
  for (let i = 1; i < listDepth; i++) {
    inner = `@->map(${inner})`;
  }
  return `${fieldExpr}->map(${inner})`;
}

/** Unwrap NonNull/List wrappers; report list nesting depth. */
function unwrapInputType(inputType: GraphQLInputType): {
  named: GraphQLInputType;
  isList: boolean;
  listDepth: number;
} {
  let t: GraphQLInputType = inputType;
  let listDepth = 0;
  while (isNonNullType(t) || isListType(t)) {
    if (isListType(t)) {
      listDepth += 1;
    }
    t = t.ofType as GraphQLInputType;
  }
  return { named: t, isList: listDepth > 0, listDepth };
}

/** List nesting depth for an output field type (NonNull ignored). */
function outputListDepth(type: GraphQLOutputType): number {
  let t: GraphQLOutputType = type;
  let depth = 0;
  while (isNonNullType(t) || isListType(t)) {
    if (isListType(t)) {
      depth += 1;
    }
    t = t.ofType;
  }
  return depth;
}

/**
 * Response field: JSON value → GraphQL enum name via `->match`.
 * Emits one `->map` per list wrapper (mirrors body-side list depth).
 */
function wrapResponseFieldExprWithEnumMatch(
  fieldExpr: string,
  enumType: GraphQLEnumType,
  listDepth: number,
): string {
  const pairs = getEnumNameToJsonRemap(enumType);
  if (!pairs.length) {
    return fieldExpr;
  }
  const arms = pairs
    .map(([gql, json]) => `[${JSON.stringify(json)}, ${JSON.stringify(gql)}]`)
    .join(', ');
  if (listDepth <= 0) {
    return `${fieldExpr}->match(${arms}, [@, @])`;
  }
  let inner = `@->match(${arms}, [@, @])`;
  for (let i = 1; i < listDepth; i++) {
    inner = `@->map(${inner})`;
  }
  return `${fieldExpr}->map(${inner})`;
}

/**
 * Rewrite `{$args.x}` in a Connectors path when `x` is a remapped enum argument.
 */
export function rewriteConnectPathEnumArgs(
  path: string,
  args: ReadonlyArray<GraphQLArgument> | Record<string, { type: any; name?: string }> | undefined,
): string {
  if (!path || !args) {
    return path;
  }
  const argList = Array.isArray(args)
    ? args
    : Object.entries(args).map(([name, arg]) => ({ ...arg, name: arg.name || name }));
  let next = path;
  for (const arg of argList) {
    let t = arg.type;
    while (isNonNullType(t) || isListType(t)) {
      t = t.ofType;
    }
    if (!isEnumType(t)) continue;
    const pairs = getEnumNameToJsonRemap(t);
    if (!pairs.length) continue;
    const bare = `$args.${arg.name}`;
    const wrapped = wrapArgExprWithEnumMatch(bare, t);
    // {$args.x} → {$args.x->match(...)}
    next = next.replaceAll(`{${bare}}`, `{${wrapped}}`);
  }
  return next;
}

/**
 * Path to a JSON property in Connectors selection/mapping language.
 * Safe idents stay bare (`foo` / `$.foo`); reserved/hyphenated keys use
 * `$->get("…")` - Apollo Router's selection parser hits `Eof` on `$["…"]`.
 */
export function connectorsJsonKeyPath(jsonName: string, opts?: { rootDollar?: boolean }): string {
  if (/^[A-Za-z_][\w]*$/.test(jsonName)) {
    return opts?.rootDollar ? `$.${jsonName}` : jsonName;
  }
  return `$->get(${JSON.stringify(jsonName)})`;
}

export type DiscriminatorInfo = {
  field: string;
  /** JSON discriminator value → GraphQL concrete type name */
  mapping: [string, string][];
};

export function getDiscriminatorInfo(type: {
  getFields?: () => Record<string, unknown>;
  astNode?: { directives?: readonly any[] } | null;
  extensions?: unknown;
}): DiscriminatorInfo | null {
  const ext = ((type.extensions as any)?.directives?.discriminator || []) as Array<{
    field?: string;
    mapping?: [string, string][];
  }>;
  const fromExt = ext[0];
  const fromAst = type.astNode?.directives?.find((d: any) => d.name.value === 'discriminator');
  let field = fromExt?.field;
  let mapping = fromExt?.mapping;
  if (!field && fromAst) {
    for (const arg of fromAst.arguments || []) {
      if (arg.name.value === 'field' && arg.value.kind === 'StringValue') {
        field = arg.value.value;
      }
      if (arg.name.value === 'mapping' && arg.value.kind === 'ListValue') {
        mapping = arg.value.values
          .filter((v: any) => v.kind === 'ListValue' && v.values.length >= 2)
          .map((v: any) => [
            v.values[0].value ?? String(v.values[0]),
            v.values[1].value ?? String(v.values[1]),
          ]);
      }
    }
  }
  if (!field || !mapping?.length) {
    return null;
  }
  return { field, mapping };
}

/**
 * Property-discriminator match that yields GraphQL type *names* (string arms).
 * Used when embedding into `$status->match` defaults - not for abstract field selections.
 */
export function buildDiscriminatorStringMatchExpr(type: {
  getFields?: () => Record<string, unknown>;
  astNode?: { directives?: readonly any[] } | null;
  extensions?: unknown;
}): string {
  const info = getDiscriminatorInfo(type);
  if (!info) return '';
  const fieldPath = connectorsJsonKeyPath(info.field, { rootDollar: true });
  const arms = info.mapping
    .map(([json, typeName]) => `[${JSON.stringify(json)}, ${JSON.stringify(typeName)}]`)
    .join(', ');
  return `${fieldPath}->match(${arms})`;
}

/**
 * Federation Connectors v0.4 abstract-type spread:
 * `... $_type->match(["JSON", { __typename: "GqlType", exclusiveField }], …)`
 *
 * Router rejects `__typename: $._type->match([…, "Type"])` (non-literal Shape).
 * `exclusiveFieldsByType` maps GraphQL type name → selection fragment inside the branch object.
 */
export function buildDiscriminatorAbstractSpread(
  type: {
    getFields?: () => Record<string, unknown>;
    astNode?: { directives?: readonly any[] } | null;
    extensions?: unknown;
  },
  exclusiveFieldsByType: Record<string, string> = {},
): string {
  const info = getDiscriminatorInfo(type);
  if (!info) return '';
  const fieldPath = connectorsJsonKeyPath(info.field, { rootDollar: true });
  const arms = info.mapping
    .map(([json, typeName]) => {
      const exclusive = exclusiveFieldsByType[typeName]?.trim();
      const objectLit = exclusive
        ? `{ __typename: ${JSON.stringify(typeName)}, ${exclusive} }`
        : `{ __typename: ${JSON.stringify(typeName)} }`;
      return `[${JSON.stringify(json)}, ${objectLit}]`;
    })
    .join(', ');
  return `... ${fieldPath}->match(${arms})`;
}

/**
 * @deprecated Prefer {@link buildDiscriminatorAbstractSpread} for selections.
 * Kept as a thin wrapper that returns the abstract spread (Router-safe).
 */
export function buildDiscriminatorTypenameSelection(type: {
  getFields?: () => Record<string, unknown>;
  astNode?: { directives?: readonly any[] } | null;
  extensions?: unknown;
}): string {
  return buildDiscriminatorAbstractSpread(type);
}

/**
 * Convert Mesh/OpenAPI link parameter interpolations into Connectors expressions.
 * Examples:
 * - `{root.$response.body#/employerId}` → `{$this.employerId}`
 * - `{root.$request.path.username}` → `{$this.username}`
 * - `acme` → `$("acme")` (header/query/body); path substitution uses
 *   {@link connectorsPathSegmentFromLinkExpr} so hardcoded path params become
 *   plain segments (`/…/acme`), not `/…/$("acme")`.
 */
export function toConnectLinkExpression(interpolation: unknown): string {
  if (interpolation == null) {
    return '$("")';
  }
  if (typeof interpolation !== 'string') {
    return `$(${JSON.stringify(interpolation)})`;
  }
  const raw = interpolation.trim();
  if (!raw) {
    return '$("")';
  }
  if (!raw.includes('{') && !raw.startsWith('$')) {
    return `$(${JSON.stringify(raw)})`;
  }

  const toThisPath = (pointer: string) =>
    pointer
      .split('/')
      .filter(Boolean)
      .map(segment => sanitizeNameForGraphQL(segment))
      .join('.');

  // Response body fields are present on the parent object after @connect selection.
  const bodyPointer = raw.match(/^\{root\.\$response\.body(?:#\/|\.)(.+)\}$/);
  if (bodyPointer) {
    return `{$this.${toThisPath(bodyPointer[1])}}`;
  }
  // `$request.path|query` must read Mesh response metadata from the request that
  // produced the parent object (legacy OpenAPI-to-GraphQL link semantics), not `$this`.
  const requestPathOrQuery = raw.match(/^\{root\.\$request\.(path|query)\.(.+)\}$/);
  if (requestPathOrQuery) {
    const loc = requestPathOrQuery[1];
    const pointer = requestPathOrQuery[2];
    // Path args are GraphQL-sanitized on the parent request; query keys stay as in the URL.
    const key = loc === 'path' ? toThisPath(pointer) : pointer;
    return `{root.$request.${loc}.${key}}`;
  }
  // Global Mesh response/request interpolations used by scanner/link fixtures
  if (
    /\{root\.\$\w+/.test(raw) ||
    /\{root\.\$request\./.test(raw) ||
    /\{root\.\$response\./.test(raw)
  ) {
    return raw;
  }

  // HATEOAS / OpenAPI link args: `{root['id']}` / `{root["supplierId"]}` / `{root.id}`
  // → Apollo `{$this.id}` (parent object field after @connect selection).
  const rootBracket = raw.match(/^\{root\[['"]([^'"]+)['"]\]\}$/);
  if (rootBracket) {
    const field = sanitizeNameForGraphQL(rootBracket[1]);
    return `{$this.${field}}`;
  }
  const rootDot = raw.match(/^\{root\.([A-Za-z_][\w]*)\}$/);
  if (rootDot) {
    return `{$this.${rootDot[1]}}`;
  }

  // Fall back: normalize Mesh → Connectors, then rewrite leftover response body pointers.
  return toConnectPathTemplate(raw)
    .replace(/\{\$this\.\$response\.body#\/([^}]+)\}/g, (_, pointer: string) => {
      return `{$this.${toThisPath(pointer)}}`;
    })
    .replace(/\{\$this\.\$response\.body\.([^}]+)\}/g, (_, pointer: string) => {
      return `{$this.${toThisPath(pointer)}}`;
    })
    .replace(/\{root\[['"]([^'"]+)['"]\]\}/g, (_, key: string) => {
      return `{$this.${sanitizeNameForGraphQL(key)}}`;
    })
    .replace(/\{root\.([A-Za-z_][\w]*)\}/g, '{$this.$1}');
}

/**
 * Bake a link expression into a Connectors `http.GET`/`POST`/… path template.
 * Hardcoded `$("Charles")` → path segment `Charles` (URL-encoded). Dynamic
 * `{$this.id}` / `{…}` interpolations are kept as-is.
 */
export function connectorsPathSegmentFromLinkExpr(connectExpr: string): string {
  const trimmed = connectExpr.trim();
  // `$("lit")` / `$(42)` / `$(true)` - static path segment, not a runtime expr.
  if (trimmed.startsWith('$(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(2, -1).trim();
    try {
      const value = JSON.parse(inner);
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return encodeURIComponent(String(value));
      }
    } catch {
      // Not a JSON literal inside `$()` - fall through.
    }
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  // Bare `$this…` / `$args…` paths need `{…}` for Connectors path interpolations.
  if (trimmed.startsWith('$')) {
    return `{${trimmed}}`;
  }
  return trimmed;
}

/**
 * Connectors / Hive already default to JSON request/response bodies. Stamping
 * bare `Accept` / `Content-Type: application/json` only adds SDL noise - keep
 * versioned, vendor, multi-value, or odata.metadata Accepts (and non-JSON types).
 */
export function isDefaultJsonHttpHeader(name: string, value: string | undefined | null): boolean {
  const n = name.toLowerCase();
  if (n !== 'accept' && n !== 'content-type') {
    return false;
  }
  if (value == null) {
    return false;
  }
  const normalized = String(value).toLowerCase().replace(/\s+/g, '');
  return normalized === 'application/json' || normalized === 'application/json;charset=utf-8';
}

export function headersToConnectMappings(
  headers?: Record<string, string> | [string, string][],
  sourceHeaders?: Record<string, string> | [string, string][],
): Array<{ name: string; value?: string; from?: string }> | undefined {
  if (!headers) {
    return undefined;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  if (!entries.length) {
    return undefined;
  }
  const sourceEntries = sourceHeaders
    ? Array.isArray(sourceHeaders)
      ? sourceHeaders
      : Object.entries(sourceHeaders)
    : [];
  const sourceByName = new Map(
    sourceEntries.map(([name, value]) => [name.toLowerCase(), String(value)]),
  );
  const mapped: Array<{ name: string; value?: string; from?: string }> = [];
  for (const [name, value] of entries) {
    const interpolated = toConnectPathTemplate(String(value));
    // Single unmodified `{$context.headers.X}` / `{$request.headers.X}` -> from: "X".
    // Compound templates, brackets, arrows, `:default`, and `|modifier` stay as value:.
    const fromHeader = tryPromoteIncomingHeaderFromTemplate(interpolated);
    if (fromHeader != null) {
      mapped.push({ name, from: fromHeader });
      continue;
    }
    if (isDefaultJsonHttpHeader(name, interpolated)) {
      // Keep an explicit operation default when it overrides a conflicting
      // source-level Content-Type / Accept (operation must win).
      const sourceRaw = sourceByName.get(name.toLowerCase());
      if (sourceRaw != null && !isDefaultJsonHttpHeader(name, toConnectPathTemplate(sourceRaw))) {
        mapped.push({ name, value: interpolated });
      }
      continue;
    }
    mapped.push({ name, value: interpolated });
  }
  return mapped.length ? mapped : undefined;
}

function collectObjectPropertyNames(
  schema:
    | { type?: string; properties?: Record<string, unknown>; anyOf?: any[]; oneOf?: any[] }
    | undefined,
  opts: { includeUnionBranches?: boolean } = { includeUnionBranches: true },
): string[] {
  if (!schema) return [];
  if (schema.properties && typeof schema.properties === 'object') {
    return Object.keys(schema.properties);
  }
  if (!opts.includeUnionBranches) {
    return [];
  }
  for (const branch of [...(schema.anyOf || []), ...(schema.oneOf || [])]) {
    const props = branch?.properties as Record<string, unknown> | undefined;
    if (props && typeof props === 'object') {
      return Object.keys(props);
    }
  }
  return [];
}

function formatQueryParamKey(queryParam: string): string {
  return /^[A-Za-z_][\w]*$/.test(queryParam) ? queryParam : JSON.stringify(queryParam);
}

/**
 * GraphQL `@oneOf` input field name for a JSON Schema branch - matches
 * `getValidTypeName({ isInput: true })` (`sanitize(title + '_Input')`).
 */
function oneOfBranchInputFieldName(branch: { title?: string } | undefined): string | undefined {
  if (!branch?.title) return undefined;
  return sanitizeNameForGraphQL(String(branch.title) + '_Input');
}

/**
 * Property → `$args` path pairs for object / `@oneOf` / `anyOf` args.
 * URL keys keep the original OpenAPI property name; value paths use the
 * GraphQL-sanitized field name (and oneOf branch wrapper when present).
 */
/**
 * Property → `$args` path pairs for object / `@oneOf` / `anyOf` args (one level).
 * URL keys keep the original OpenAPI property name; value paths use the
 * GraphQL-sanitized field name (and oneOf branch wrapper when present).
 * Nested object leaves inside oneOf/deepObject use `collectDeepObjectEntries` /
 * `collectOneOfDeepObjectEntries` instead.
 */
function collectPropertyPaths(
  argName: string,
  argSchema: { properties?: Record<string, unknown>; anyOf?: any[]; oneOf?: any[] } | undefined,
): Array<{ prop: string; path: string }> {
  if (argSchema?.properties && typeof argSchema.properties === 'object') {
    return Object.keys(argSchema.properties).map(prop => ({
      prop,
      path: `$args.${argName}.${sanitizeNameForGraphQL(prop)}`,
    }));
  }
  const paths: Array<{ prop: string; path: string }> = [];
  for (const branch of [...(argSchema?.oneOf || []), ...(argSchema?.anyOf || [])]) {
    const branchField = oneOfBranchInputFieldName(branch);
    const props = branch?.properties as Record<string, unknown> | undefined;
    if (!branchField || !props || typeof props !== 'object') continue;
    for (const prop of Object.keys(props)) {
      paths.push({
        prop,
        path: `$args.${argName}.${branchField}.${sanitizeNameForGraphQL(prop)}`,
      });
    }
  }
  return paths;
}

function isObjectLikeSchema(
  schema: { type?: string; properties?: Record<string, unknown> } | undefined,
): boolean {
  return Boolean(
    schema &&
    (schema.type === 'object' || (schema.properties && typeof schema.properties === 'object')),
  );
}

/**
 * Unroll recursive `$ref` deepObject schemas this many times (russianDoll).
 * Counted separately from root depth so a cycle that starts deep still expands.
 * Finite (acyclic) trees ignore this and expand to their leaves.
 */
const DEEP_OBJECT_CYCLE_UNROLL_DEPTH = 4;

/** Absolute backstop for pathological acyclic schemas; exceeding throws. */
const DEEP_OBJECT_ABSOLUTE_MAX_DEPTH = 32;

/**
 * deepObject leaf paths: `filter[gt]` / `russianDoll[nestedDoll][name]` → `$args.…`.
 * Recurses into nested object properties so runtime never receives a plain object
 * value. Acyclic schemas keep every leaf; cyclic `$ref` graphs (same schema object
 * on the ancestor path) are unrolled up to `DEEP_OBJECT_CYCLE_UNROLL_DEPTH`, then
 * emit the nested object path so over-limit values throw at serialize time.
 */
function collectDeepObjectEntries(
  keyPrefix: string,
  pathPrefix: string,
  schema: { type?: string; properties?: Record<string, any> } | undefined,
  depth = 0,
  ancestors: Set<object> = new Set(),
  cycleUnrolls = 0,
): Array<{ deepKey: string; path: string }> {
  const props = schema?.properties;
  if (!props || typeof props !== 'object') {
    return [];
  }
  const onCycle = Boolean(schema && typeof schema === 'object' && ancestors.has(schema));
  if (onCycle && cycleUnrolls >= DEEP_OBJECT_CYCLE_UNROLL_DEPTH) {
    // Emit the nested object path itself so over-limit runtime values hit
    // serializeConnectQueryParams and throw instead of being silently dropped.
    return [{ deepKey: keyPrefix, path: pathPrefix }];
  }
  if (!onCycle && depth > DEEP_OBJECT_ABSOLUTE_MAX_DEPTH) {
    throw new Error(
      `http.queryParams deepObject expansion exceeded max depth ${DEEP_OBJECT_ABSOLUTE_MAX_DEPTH} at "${pathPrefix}"`,
    );
  }

  const nextAncestors =
    schema && typeof schema === 'object' ? new Set(ancestors).add(schema) : ancestors;
  const nextCycleUnrolls = onCycle ? cycleUnrolls + 1 : cycleUnrolls;

  const out: Array<{ deepKey: string; path: string }> = [];
  for (const [prop, raw] of Object.entries(props)) {
    const propSchema = raw as { type?: string; properties?: Record<string, any> } | undefined;
    const deepKey = `${keyPrefix}[${prop}]`;
    const path = `${pathPrefix}.${sanitizeNameForGraphQL(prop)}`;
    if (isObjectLikeSchema(propSchema) && propSchema?.properties) {
      out.push(
        ...collectDeepObjectEntries(
          deepKey,
          path,
          propSchema,
          depth + 1,
          nextAncestors,
          nextCycleUnrolls,
        ),
      );
      continue;
    }
    out.push({ deepKey, path });
  }
  return out;
}

/**
 * deepObject paths for `@oneOf` / `anyOf` args: expand each branch's nested
 * leaves while preserving the GraphQL branch wrapper in the `$args` path.
 */
function collectOneOfDeepObjectEntries(
  queryParam: string,
  argName: string,
  argSchema: { anyOf?: any[]; oneOf?: any[] } | undefined,
): Array<{ deepKey: string; path: string }> {
  const out: Array<{ deepKey: string; path: string }> = [];
  for (const branch of [...(argSchema?.oneOf || []), ...(argSchema?.anyOf || [])]) {
    const branchField = oneOfBranchInputFieldName(branch);
    if (!branchField) continue;
    out.push(...collectDeepObjectEntries(queryParam, `$args.${argName}.${branchField}`, branch));
  }
  return out;
}

/**
 * Root deepObject entries: prefer nested property expansion; for `@oneOf` /
 * `anyOf` without direct properties, expand each branch to its leaves.
 */
function collectRootDeepObjectEntries(
  queryParam: string,
  argName: string,
  argSchema:
    { type?: string; properties?: Record<string, any>; anyOf?: any[]; oneOf?: any[] } | undefined,
): Array<{ deepKey: string; path: string }> {
  const nested = collectDeepObjectEntries(queryParam, `$args.${argName}`, argSchema);
  if (nested.length) {
    return nested;
  }
  const fromBranches = collectOneOfDeepObjectEntries(queryParam, argName, argSchema);
  if (fromBranches.length) {
    return fromBranches;
  }
  // Scalar / unknown object oneOf: keep one-level branch paths.
  return collectPropertyPaths(argName, argSchema).map(({ prop, path }) => ({
    deepKey: `${queryParam}[${prop}]`,
    path,
  }));
}

/**
 * form+explode on a `@oneOf` / `anyOf` object: emit every branch property as a
 * sibling query key via `$args.arg.Branch_Input.prop`. Null paths are omitted at
 * runtime, so only the selected GraphQL oneOf variant contributes.
 */
function buildFormExplodeOneOfLines(
  argName: string,
  argSchema: { oneOf?: any[]; anyOf?: any[]; properties?: Record<string, unknown> } | undefined,
): string[] | undefined {
  // Direct `properties` are handled by the caller; only emit branch wrappers here.
  const branchPaths = collectPropertyPaths(argName, {
    oneOf: argSchema?.oneOf,
    anyOf: argSchema?.anyOf,
  });
  if (!branchPaths.length) return undefined;
  return branchPaths.map(({ prop, path }) => `  ${formatQueryParamKey(prop)}: ${path}`);
}

/**
 * When object properties need GraphQL name sanitization (`min-price` → `min_price`),
 * bake an `$args.foo { "min-price": min_price … }` subselection so `->jsonStringify()`
 * emits upstream JSON names (SDL-safe through composition / subgraph extraction).
 */
type JsonStringifyRemapSchema = {
  properties?: Record<string, any>;
  oneOf?: any[];
  anyOf?: any[];
};

/**
 * Merge two JSON Schema fragments for remap baking so shared property names
 * across `@oneOf` / `anyOf` branches keep nested remaps from every branch
 * (e.g. `details.label` in one branch and `details.min-price` in another).
 */
function mergeJsonStringifyRemapSchemas(
  a: JsonStringifyRemapSchema | undefined,
  b: JsonStringifyRemapSchema | undefined,
): JsonStringifyRemapSchema | undefined {
  if (!a) return b;
  if (!b) return a;
  const properties: Record<string, any> = { ...(a.properties || {}) };
  for (const [key, value] of Object.entries(b.properties || {})) {
    properties[key] =
      key in properties
        ? (mergeJsonStringifyRemapSchemas(
            properties[key] as JsonStringifyRemapSchema,
            value as JsonStringifyRemapSchema,
          ) ?? value)
        : value;
  }
  const oneOf = [...(a.oneOf || []), ...(b.oneOf || [])];
  const anyOf = [...(a.anyOf || []), ...(b.anyOf || [])];
  const out: JsonStringifyRemapSchema = {};
  if (Object.keys(properties).length) {
    out.properties = properties;
  }
  if (oneOf.length) {
    out.oneOf = oneOf;
  }
  if (anyOf.length) {
    out.anyOf = anyOf;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Flatten object / `@oneOf` / `anyOf` properties, merging same-named properties
 * across branches so nested remaps are not dropped by a first-seen skip.
 */
function collectMergedJsonStringifyProperties(
  schema: JsonStringifyRemapSchema | undefined,
  depth = 0,
): Record<string, any> | undefined {
  if (!schema || depth > 4) {
    return undefined;
  }
  const merged: Record<string, any> = {};
  const mergeProp = (jsonName: string, raw: any) => {
    merged[jsonName] =
      jsonName in merged
        ? (mergeJsonStringifyRemapSchemas(
            merged[jsonName] as JsonStringifyRemapSchema,
            raw as JsonStringifyRemapSchema,
          ) ?? raw)
        : raw;
  };
  if (schema.properties && typeof schema.properties === 'object') {
    for (const [jsonName, raw] of Object.entries(schema.properties)) {
      mergeProp(jsonName, raw);
    }
  }
  for (const branch of [...(schema.oneOf || []), ...(schema.anyOf || [])]) {
    const fromBranch = collectMergedJsonStringifyProperties(
      branch as JsonStringifyRemapSchema | undefined,
      depth + 1,
    );
    if (!fromBranch) {
      continue;
    }
    for (const [jsonName, raw] of Object.entries(fromBranch)) {
      mergeProp(jsonName, raw);
    }
  }
  return Object.keys(merged).length ? merged : undefined;
}

/**
 * Collect property remap lines for `->jsonStringify()` selections.
 * Walks object properties and flattens `@oneOf` / `anyOf` branch properties
 * (runtime unwraps the selected branch before applySelection, so branch wrapper
 * field names are not emitted). Same-named properties across branches are merged
 * so nested remaps from later branches are preserved.
 */
function buildJsonStringifyRemapSubselection(
  schema: JsonStringifyRemapSchema | undefined,
  depth = 0,
): string | undefined {
  const properties = collectMergedJsonStringifyProperties(schema, depth);
  if (!properties) {
    return undefined;
  }
  const lines: string[] = [];
  let hasRemap = false;
  for (const [jsonName, raw] of Object.entries(properties)) {
    const gqlName = sanitizeNameForGraphQL(jsonName);
    if (jsonName !== gqlName) {
      hasRemap = true;
    }
    const nested = buildJsonStringifyRemapSubselection(
      raw as JsonStringifyRemapSchema | undefined,
      depth + 1,
    );
    if (nested) {
      hasRemap = true;
    }
    const lhs = /^[A-Za-z_][\w]*$/.test(jsonName) ? jsonName : JSON.stringify(jsonName);
    if (nested) {
      lines.push(
        jsonName !== gqlName ? `${lhs}: ${gqlName} { ${nested} }` : `${gqlName} { ${nested} }`,
      );
    } else if (jsonName !== gqlName) {
      lines.push(`${lhs}: ${gqlName}`);
    } else {
      lines.push(gqlName);
    }
  }
  return hasRemap ? lines.join(' ') : undefined;
}

function buildJsonStringifyArgExpr(
  argName: string,
  argSchema: JsonStringifyRemapSchema | { type?: string } | undefined,
): string {
  const sub = buildJsonStringifyRemapSubselection(
    argSchema as JsonStringifyRemapSchema | undefined,
  );
  if (sub) {
    return `$args.${argName} { ${sub} }->jsonStringify()`;
  }
  return `$args.${argName}->jsonStringify()`;
}

/**
 * Build Connectors `http.queryParams` mapping from Mesh queryParamArgMap.
 *
 * Bake OpenAPI/qs options into the mapping (no runtime per-param options):
 * - deepObject + known props → `filter[name]: $args.filter.name`
 * - form explode (destructObject, not deepObject) + known props → top-level keys
 * - form explode + `@oneOf` → `$args.arg.Branch_Input.prop` siblings (nulls omitted)
 * - allowDots + known props → `"param.prop": $args.param.prop`
 * - arrayFormat:comma (param or loader-level) → `->joinNotNull(",")`
 * - arrayFormat:brackets (param or loader-level) → `"ids[]": $args.ids`
 * - jsonStringify (loader-level) on object/array args → `->jsonStringify()`
 *   (with baked `"wire-name": gql_name` remaps when properties need sanitization)
 *
 * Remaining scalar / array args emit `$args.name` (runtime repeats arrays).
 * Open deepObject without known properties cannot expand bracket keys at
 * generation time; leave `$args.name` and document regeneration when props exist.
 * Schema-level `queryStringOptions` may still stamp options-only `@transport`
 * for form-urlencoded bodies; queryParams no longer read those at runtime.
 */
export function buildQueryParamsSelection(
  queryParamArgMap?: Record<string, string>,
  queryStringOptionsByParam?: Record<
    string,
    { arrayFormat?: string; destructObject?: boolean; deepObject?: boolean }
  >,
  argTypeMap?: Record<
    string,
    { type?: string; properties?: Record<string, unknown>; anyOf?: any[]; oneOf?: any[] }
  >,
  queryStringOptions?: { allowDots?: boolean; arrayFormat?: string; jsonStringify?: boolean },
): string | undefined {
  if (!queryParamArgMap || !Object.keys(queryParamArgMap).length) {
    return undefined;
  }
  // Object-literal form so keys like `foo:bar` stay intact (line `key: expr` cannot).
  const lines: string[] = [];
  for (const [queryParam, argName] of Object.entries(queryParamArgMap)) {
    const paramOpts = queryStringOptionsByParam?.[queryParam];
    const argSchema = argTypeMap?.[argName] || argTypeMap?.[queryParam];
    const argType = argSchema?.type;
    const propPaths = collectPropertyPaths(argName, argSchema);
    const directPropNames = collectObjectPropertyNames(argSchema, {
      includeUnionBranches: false,
    });
    const arrayFormat = paramOpts?.arrayFormat ?? queryStringOptions?.arrayFormat;

    // Explicit OpenAPI deepObject / explode:false objects win over allowDots.
    if (paramOpts?.deepObject) {
      const deepEntries = collectRootDeepObjectEntries(queryParam, argName, argSchema);
      if (deepEntries.length) {
        for (const { deepKey, path } of deepEntries) {
          lines.push(`  ${formatQueryParamKey(deepKey)}: ${path}`);
        }
        continue;
      }
      // Fall through when no known props (open object) — cannot bake brackets.
    }

    // Loader-level allowDots → dotted keys on the URL (Typesense-style).
    if (queryStringOptions?.allowDots && propPaths.length) {
      for (const { prop, path } of propPaths) {
        const dottedKey = `${queryParam}.${prop}`;
        lines.push(`  ${formatQueryParamKey(dottedKey)}: ${path}`);
      }
      continue;
    }

    // Plain object query params (no style / content:application/json): bake
    // deepObject brackets so runtime need not flatten. Skip when form+explode
    // will emit sibling keys, or when jsonStringify owns the value.
    if (
      !paramOpts?.destructObject &&
      !queryStringOptions?.jsonStringify &&
      isObjectLikeSchema(argSchema as { type?: string; properties?: Record<string, unknown> })
    ) {
      const deepEntries = collectRootDeepObjectEntries(queryParam, argName, argSchema);
      if (deepEntries.length) {
        for (const { deepKey, path } of deepEntries) {
          lines.push(`  ${formatQueryParamKey(deepKey)}: ${path}`);
        }
        continue;
      }
    }

    // OpenAPI form+explode on objects → sibling query keys (not `param[prop]`).
    if (paramOpts?.destructObject && !paramOpts?.deepObject) {
      if (directPropNames.length) {
        for (const prop of directPropNames) {
          lines.push(
            `  ${formatQueryParamKey(prop)}: $args.${argName}.${sanitizeNameForGraphQL(prop)}`,
          );
        }
        continue;
      }
      const oneOfLines = buildFormExplodeOneOfLines(argName, argSchema);
      if (oneOfLines) {
        lines.push(...oneOfLines);
        continue;
      }
    }

    // explode:false / form style arrays → comma-joined list.
    // Per-parameter comma stays joinNotNull even when loader jsonStringify is on.
    // Loader-level comma + jsonStringify keeps a single JSON string value.
    if (arrayFormat === 'comma' && argType === 'array') {
      if (queryStringOptions?.jsonStringify && paramOpts?.arrayFormat !== 'comma') {
        lines.push(
          `  ${formatQueryParamKey(queryParam)}: ${buildJsonStringifyArgExpr(argName, argSchema)}`,
        );
      } else {
        lines.push(`  ${formatQueryParamKey(queryParam)}: $args.${argName}->joinNotNull(",")`);
      }
      continue;
    }
    // `arrayFormat: 'brackets'` → bake empty brackets into the key.
    // With jsonStringify, the JSON string rides under the baked `[]` key.
    if (arrayFormat === 'brackets' && argType === 'array') {
      if (queryStringOptions?.jsonStringify) {
        lines.push(
          `  ${formatQueryParamKey(`${queryParam}[]`)}: ${buildJsonStringifyArgExpr(argName, argSchema)}`,
        );
      } else {
        lines.push(`  ${formatQueryParamKey(`${queryParam}[]`)}: $args.${argName}`);
      }
      continue;
    }
    // Loader-level jsonStringify → one JSON string value (objects / arrays).
    if (
      queryStringOptions?.jsonStringify &&
      (argType === 'object' ||
        argType === 'array' ||
        (!argType && (propPaths.length || directPropNames.length)))
    ) {
      lines.push(
        `  ${formatQueryParamKey(queryParam)}: ${buildJsonStringifyArgExpr(argName, argSchema)}`,
      );
      continue;
    }
    lines.push(`  ${formatQueryParamKey(queryParam)}: $args.${argName}`);
  }
  // Newlines required: Hive `parseQueryParamsEntries` splits on `\n`.
  return `{\n${lines.join('\n')}\n}`;
}

function unwrapType(type: GraphQLOutputType): GraphQLNamedOutputType {
  let t: GraphQLOutputType = type;
  while (isNonNullType(t) || isListType(t)) {
    t = t.ofType;
  }
  return t;
}

/** Indent nested selection lines inside `{ … }` for readable SDL `"""` blocks. */
function indentNestedSelection(nested: string): string {
  return nested
    .split('\n')
    .map(line => (line.length ? `  ${line}` : line))
    .join('\n');
}

/** `prefix { nested }` with indented nested body (multiline). */
function wrapFieldSubselection(prefix: string, nested: string): string {
  return `${prefix} {\n${indentNestedSelection(nested)}\n}`;
}

/**
 * Nested remapped input object that preserves explicit JSON null
 * (`{ settings: null }` stays in the body; missing stays omitted).
 * Populated arm is an object literal so Hive evaluates the nested selection
 * against the left value (not a stringified `settings { … }` path).
 */
function wrapNullableObjectBodyField(
  lhs: string,
  valueExpr: string,
  nested: string,
  listDepth = 0,
): string {
  const objectLit = `{\n${indentNestedSelection(nested)}\n}`;
  if (listDepth <= 0) {
    return `${lhs}: ${valueExpr}->match([null, null], [@, ${objectLit}])`;
  }
  // Per-element null so `[null, {…}]` keeps nulls instead of projecting `{}`.
  let inner = `@->match([null, null], [@, ${objectLit}])`;
  for (let i = 1; i < listDepth; i++) {
    inner = `@->map(${inner})`;
  }
  return `${lhs}: ${valueExpr}->map(${inner})`;
}

/**
 * True when the JSON Schema object member forbids undeclared properties.
 * `patternProperties` still admit keys outside declared `properties`, so those
 * members are not closed for dual-key abstract spreads.
 */
function objectTypeForbidsAdditionalProperties(type: GraphQLObjectType): boolean {
  const ext = type.extensions as
    { additionalProperties?: unknown; patternProperties?: unknown } | undefined;
  if (ext?.patternProperties) {
    return false;
  }
  return ext?.additionalProperties === false;
}

/** JSON path for an object field, honoring `@resolveRootField`. */
function connectorsPathForObjectField(objectType: GraphQLObjectType, fieldName: string): string {
  const field = objectType.getFields()[fieldName];
  if (!field) {
    return fieldName;
  }
  const dirs = getDirectiveExtensions(field);
  const rrf =
    dirs?.resolveRootField?.[0]?.field ||
    (field.extensions as any)?.directives?.resolveRootField?.[0]?.field ||
    field.astNode?.directives
      ?.find(d => d.name.value === 'resolveRootField')
      ?.arguments?.find(a => a.name.value === 'field');
  let jsonName: string | undefined;
  if (typeof rrf === 'string') {
    jsonName = rrf;
  } else if (rrf && typeof rrf === 'object' && 'value' in rrf) {
    const v = (rrf as { value?: { value?: string } | string }).value;
    jsonName = typeof v === 'string' ? v : v?.value;
  }
  return jsonName && jsonName !== fieldName ? connectorsJsonKeyPath(jsonName) : fieldName;
}

/** Compact length for `maxLength` checks (newlines/indent are SDL sugar only). */
function compactSelectionLength(selection: string): number {
  return selection.replace(/\s+/g, ' ').trim().length;
}

/**
 * Read `@statusCodeTypeName` mappings from a union (AST or extensions).
 */
export function getStatusCodeTypeNameMappings(
  unionType: GraphQLUnionType,
): Array<{ statusCode: string; typeName: string }> {
  const mappings: Array<{ statusCode: string; typeName: string }> = [];
  const fromExt = ((unionType.extensions as any)?.directives?.statusCodeTypeName || []) as Array<{
    statusCode?: string | number | Array<string | number>;
    typeName?: string;
  }>;
  for (const entry of fromExt) {
    if (entry?.typeName == null || entry.statusCode == null) continue;
    const codes = Array.isArray(entry.statusCode) ? entry.statusCode : [entry.statusCode];
    for (const code of codes) {
      mappings.push({ statusCode: String(code), typeName: entry.typeName });
    }
  }
  for (const directive of unionType.astNode?.directives || []) {
    if (directive.name.value !== 'statusCodeTypeName') continue;
    let statusCode: string | undefined;
    let typeName: string | undefined;
    for (const arg of directive.arguments || []) {
      if (arg.name.value === 'statusCode' && arg.value.kind === 'StringValue') {
        statusCode = arg.value.value;
      } else if (arg.name.value === 'statusCode' && arg.value.kind === 'IntValue') {
        statusCode = arg.value.value;
      } else if (arg.name.value === 'typeName' && arg.value.kind === 'StringValue') {
        typeName = arg.value.value;
      }
    }
    if (statusCode != null && typeName != null) {
      mappings.push({ statusCode, typeName });
    }
  }
  return mappings;
}

/**
 * Federation Connectors status-union helpers: `isSuccess` + `__typename` via `$status->match`.
 *
 * Concrete status→type arms use type names. Statuses that map to a discriminator
 * interface / abstract parent use that type's `@discriminator` `->match` expr as the
 * arm/default value so Router+Hive resolve without Mesh `@discriminator` at runtime.
 */
export function buildStatusUnionConnectExtras(
  unionType: GraphQLUnionType,
  schemaTypes?: Map<string, { astNode?: any; extensions?: any }>,
): {
  isSuccess: string;
  typenameSelection: string | null;
} | null {
  const mappings = getStatusCodeTypeNameMappings(unionType);
  if (!mappings.length) {
    return null;
  }
  const toMatchKey = (code: string) => {
    const asNum = Number(code);
    return Number.isFinite(asNum) && String(asNum) === code ? String(asNum) : JSON.stringify(code);
  };
  const memberNames = new Set(unionType.getTypes().map(t => t.name));
  const hasDefault = mappings.some(m => m.statusCode === 'default');
  const explicitMappings = mappings.filter(m => m.statusCode !== 'default');
  const resolveTypenameExpr = (typeName: string): string => {
    if (memberNames.has(typeName)) {
      return JSON.stringify(typeName);
    }
    // Abstract / discriminator parent - prefer property match over the interface name.
    const abstractType =
      schemaTypes?.get(typeName) ||
      unionType.getTypes().find(t => t.name === typeName) ||
      // Interface may not be a union member; look at implementations' interfaces via extensions.
      null;
    // Nested `$status->match` arms need a *string* typename expr, not an abstract spread.
    let disc = abstractType ? buildDiscriminatorStringMatchExpr(abstractType) : '';
    if (!disc) {
      for (const member of unionType.getTypes()) {
        const ifaces = (member as any).getInterfaces?.() || [];
        for (const iface of ifaces) {
          if (iface.name === typeName) {
            disc = buildDiscriminatorStringMatchExpr(iface);
            if (disc) break;
          }
        }
        if (disc) break;
      }
    }
    if (disc) {
      return disc;
    }
    return JSON.stringify(typeName);
  };
  const successArms = explicitMappings.map(m => `[${toMatchKey(m.statusCode)}, true]`).join(', ');
  const typenameArms = explicitMappings
    .map(m => `[${toMatchKey(m.statusCode)}, ${resolveTypenameExpr(m.typeName)}]`)
    .join(', ');
  const defaultMapping = mappings.find(m => m.statusCode === 'default');
  const defaultExpr = defaultMapping
    ? resolveTypenameExpr(defaultMapping.typeName)
    : explicitMappings.length
      ? // Prefer abstract/success mapping when mixed; else first concrete.
        resolveTypenameExpr(
          explicitMappings.find(m => !memberNames.has(m.typeName))?.typeName ||
            explicitMappings[0].typeName,
        )
      : 'null';
  // When every non-default arm is concrete and equals default, keep the simple form.
  const typenameSelection = typenameArms
    ? `__typename: $status->match(${typenameArms}, [@, ${defaultExpr}])`
    : defaultExpr !== 'null'
      ? `__typename: $status->match([@, ${defaultExpr}])`
      : null;
  return {
    isSuccess: `$status->match(${successArms ? `${successArms}, ` : ''}[@, ${hasDefault}])`,
    typenameSelection,
  };
}

/**
 * True when `type` (or nested object/union members) has an enum whose JSON
 * value differs from the GraphQL name - those need response `->match` arms.
 */
export function typeTreeHasRemappedEnum(
  type: GraphQLOutputType,
  visited: Set<string> = new Set(),
): boolean {
  const named = unwrapType(type);
  if (visited.has(named.name)) {
    return false;
  }
  visited.add(named.name);
  if (isEnumType(named)) {
    return getEnumNameToJsonRemap(named).length > 0;
  }
  if (isUnionType(named)) {
    return named.getTypes().some(member => typeTreeHasRemappedEnum(member, visited));
  }
  if (isObjectType(named) || isInterfaceType(named)) {
    return Object.values(named.getFields()).some(field =>
      typeTreeHasRemappedEnum(field.type, visited),
    );
  }
  return false;
}

/** Collapse a member selection into Apollo object-literal fields (comma-separated). */
function selectionToObjectLitFields(selection: string): string {
  return extractTopLevelSelectionFields(selection)
    .map(([, block]) => block.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * Connectors v0.4 abstract-type spread for plain oneOf unions (no OpenAPI
 * discriminator / status map). Uses presence of an exclusive member field:
 *
 * `... $(id ?? null)->match([null, { __typename: "Error", … }], [@, { __typename: "Customer", … }])`
 *
 * Router requires literal `__typename` in every branch
 * (https://www.apollographql.com/docs/graphos/connectors/mapping/abstract-types).
 * Two object members with exclusive fields only; otherwise returns ''.
 */
export function buildPlainOneOfAbstractSelection(
  unionType: GraphQLUnionType,
  options: {
    skipFields?: Set<string>;
    depth?: number;
    implementations?: ReadonlyArray<GraphQLOutputType>;
    leavesOnly?: boolean;
    limit?: ResolvedConnectSelectionLimit;
    visited?: ReadonlySet<string>;
  } = {},
): string {
  const members = unionType.getTypes();
  if (members.length !== 2 || !members.every(isObjectType)) {
    return '';
  }
  const [a, b] = members;
  const aFields = a.getFields();
  const bFields = b.getFields();
  const aExclusive = Object.keys(aFields)
    .map(String)
    .filter(name => !(name in bFields));
  const bExclusive = Object.keys(bFields)
    .map(String)
    .filter(name => !(name in aFields));
  // Only NonNull *scalar/enum* exclusives (not lists/objects) are sound
  // presence discriminators. Optional exclusives miss on valid payloads.
  // Object- or list-valued exclusives must not be the match left: Hive
  // projects object-literal arms against an object/array left (`typeof []`
  // is `'object'`), so member fields would be read from the discriminator
  // instead of `$`. `getNamedType` unwraps `[String]!` → String, so reject
  // list wrappers before the named-type check.
  const pickRequiredExclusive = (
    exclusive: string[],
    fields: ReturnType<GraphQLObjectType['getFields']>,
  ): string | undefined =>
    exclusive.find(name => {
      const fieldType = fields[name].type;
      if (!isNonNullType(fieldType)) {
        return false;
      }
      // Unwrap NonNull wrappers only; reject list-valued exclusives even when
      // the named type is scalar/enum (`[String]!` → getNamedType → String).
      let inner: GraphQLOutputType = fieldType.ofType;
      while (isNonNullType(inner)) {
        inner = inner.ofType;
      }
      if (isListType(inner)) {
        return false;
      }
      const named = getNamedType(inner);
      // JSON / JSONObject / Any can hold objects/arrays at runtime; using them as
      // match left re-roots member projection (same bug as object exclusives).
      if (!isScalarType(named) && !isEnumType(named)) {
        return false;
      }
      if (named.name === 'JSON' || named.name === 'JSONObject' || named.name === 'Any') {
        return false;
      }
      // GraphQL enum shape is not enough: object/array `@enum` wire values as the
      // match left would re-root member projections the same way.
      if (isEnumType(named)) {
        const pairs = getEnumNameToJsonRemap(named);
        if (pairs.some(([, json]) => json !== null && typeof json === 'object')) {
          return false;
        }
      }
      return true;
    });
  const aKey = pickRequiredExclusive(aExclusive, aFields);
  const bKey = pickRequiredExclusive(bExclusive, bFields);
  // Presence alone is not exclusive when JSON Schema allows additional
  // properties: a valid B payload may still carry A's key. Emit literal
  // `__typename` spreads only when both members are closed
  // (`additionalProperties: false`); otherwise return '' so callers keep `$`
  // (bake) or fall back to a flat merge (expandPlainUnions) and Mesh
  // shape-based resolveType can preserve valid responses with extra keys.
  if (
    !aKey ||
    !bKey ||
    !objectTypeForbidsAdditionalProperties(a) ||
    !objectTypeForbidsAdditionalProperties(b)
  ) {
    return '';
  }
  const childOpts = {
    skipFields: options.skipFields,
    depth: (options.depth ?? 0) + 1,
    implementations: options.implementations,
    leavesOnly: options.leavesOnly,
    limit: options.limit,
    visited: options.visited,
    // Nested plain unions (e.g. Customer.contact) must still expand; `visited`
    // provides cycle protection across the member tree.
    expandPlainUnions: true,
  };
  const aBody = selectionToObjectLitFields(buildSelectionForType(a, childOpts));
  const bBody = selectionToObjectLitFields(buildSelectionForType(b, childOpts));
  if (!aBody || !bBody) {
    return '';
  }
  const aLit = `{ __typename: ${JSON.stringify(a.name)}${aBody ? `, ${aBody}` : ''} }`;
  const bLit = `{ __typename: ${JSON.stringify(b.name)}${bBody ? `, ${bBody}` : ''} }`;
  const aPath = connectorsPathForObjectField(a, aKey);
  const bPath = connectorsPathForObjectField(b, bKey);
  // only A → ALit; only B → BLit; neither / both → null (no wrong typename).
  return `... $(${aPath} ?? null)->match(\n  [null, $(${bPath} ?? null)->match([null, null], [@, ${bLit}])],\n  [@, $(${bPath} ?? null)->match([null, ${aLit}], [@, null])]\n)`;
}

/**
 * Build a Connectors selection that maps JSON fields with matching GraphQL names.
 * Skips fields that already have their own `@connect` (e.g. links).
 */
export function buildSelectionForType(
  type: GraphQLOutputType,
  options: {
    skipFields?: Set<string>;
    depth?: number;
    /** Implementing object types when `type` is an interface (exclusive fields). */
    implementations?: ReadonlyArray<GraphQLOutputType>;
    /**
     * When true, only emit scalar/enum leaves (no nested object braces).
     * Used past the soft depth cap so Router never sees bare object field names.
     */
    leavesOnly?: boolean;
    /** Resolved size/depth/over-limit rule (defaults applied if omitted). */
    limit?: ResolvedConnectSelectionLimit;
    /**
     * Types already being expanded on this path - breaks OpenAPI cycles
     * (`Volume` → `VolumeSource` → … → `Volume`) when softDepth is inactive.
     */
    visited?: ReadonlySet<string>;
    /**
     * Expand plain unions into member field selections. Default false during
     * compose pass 1 so `getFields()` does not finalize graphql-compose object
     * types before pending link fields attach. Set from
     * {@link bakePlainUnionEnumSelection} after the schema is built, or in unit
     * tests that use plain GraphQL types.
     * `true`: try abstract spreads then flat-merge.
     * `'flat'`: flat-merge only (no nested abstract spreads). Used when an open
     * parent is already flattening so nested closed unions cannot stamp a
     * foreign `__typename` onto a sibling member.
     */
    expandPlainUnions?: boolean | 'flat';
    /**
     * When true, omit cycle-wrapper field nests at every depth (used to recover
     * a fitting enclosing selection before leavesOnly / `$` fallback).
     */
    omitCycleWrappers?: boolean;
  } = {},
): string {
  const limit = options.limit ?? resolveConnectSelectionLimit();
  const {
    skipFields = new Set(),
    depth = 0,
    implementations = [],
    leavesOnly = false,
    visited = new Set(),
    expandPlainUnions = false,
    omitCycleWrappers = false,
  } = options;
  // Fresh traversal state per root build. Shared `selectionLimit` across ops
  // must not leak `visitBudgetExhausted` from a prior exhausted field.
  if (depth === 0 && !leavesOnly && !omitCycleWrappers) {
    limit.passthroughVisits = 0;
    limit.visitBudgetExhausted = false;
  }
  const childOpts = {
    skipFields,
    implementations,
    limit,
    visited,
    expandPlainUnions,
    omitCycleWrappers,
  };
  // Soft depth only applies for `leavesOnly` overLimit (Router-oriented). With
  // default `passthrough`, expand until maxLength / visit budget then `$`.
  const named = unwrapType(type);
  if (
    !leavesOnly &&
    limit.overLimit === 'passthrough' &&
    (isObjectType(named) || isInterfaceType(named) || isUnionType(named))
  ) {
    limit.passthroughVisits = (limit.passthroughVisits ?? 0) + 1;
    if (limit.passthroughVisits > limit.passthroughVisitBudget) {
      limit.visitBudgetExhausted = true;
      warnConnectSelectionPassthrough(limit, named.name);
      return '';
    }
  }
  if (!leavesOnly && limit.overLimit === 'leavesOnly' && depth > limit.softDepth) {
    return buildSelectionForType(type, { ...childOpts, depth, leavesOnly: true });
  }
  if (
    visited.has(named.name) &&
    (isObjectType(named) || isInterfaceType(named) || isUnionType(named))
  ) {
    // Cyclic schema: omit this nest (parent skips empty object expansion).
    return '';
  }
  if (isScalarType(named) || named.name === 'Void') {
    return '';
  }
  const nextVisited = new Set(visited);
  nextVisited.add(named.name);
  const nestedOpts = { ...childOpts, visited: nextVisited };
  if (isUnionType(named)) {
    const members = named.getTypes();
    if (members.length === 1) {
      return buildSelectionForType(members[0], { ...nestedOpts, depth: depth + 1 });
    }
    // Status-code unions: emit `__typename: $status->match(...)` + flattened member fields.
    // Only walk members when status mappings exist - otherwise getFields() during emit can
    // finalize graphql-compose object types before pending link fields are attached.
    const statusExtras = buildStatusUnionConnectExtras(named);
    const discTypename = buildDiscriminatorTypenameSelection(named);
    if (!statusExtras && !discTypename && !expandPlainUnions) {
      // Plain oneOf: keep `$` during compose pass 1 (shape-based resolveType + links).
      // Abstract-type expand happens later via bakePlainUnionEnumSelection.
      return '';
    }
    // Plain oneOf (#10198 / Router): prefer Connectors v0.4 abstract-type spread
    // with literal `__typename` branches over a flat field merge.
    if (!statusExtras && !discTypename && expandPlainUnions === true) {
      const abstractSel = buildPlainOneOfAbstractSelection(named, {
        ...nestedOpts,
        depth,
      });
      if (abstractSel) {
        // Partial spreads omit deep nests after the visit budget; do not commit them.
        if (limit.visitBudgetExhausted) {
          if (limit.overLimit === 'passthrough') {
            warnConnectSelectionPassthrough(limit, named.name);
            return '';
          }
        } else if (compactSelectionLength(abstractSel) > limit.maxLength) {
          if (limit.overLimit === 'passthrough') {
            warnConnectSelectionPassthrough(limit, named.name);
            return '';
          }
        } else {
          return abstractSel;
        }
      }
    }
    // Status / discriminator / abstract-fallback: merge member fields.
    // Bare `$` drops enum `->match` arms after `@enum` is stripped.
    // Nested closed unions under a flat-merge parent use `'flat'` so we never
    // concatenate foreign abstract spreads that stamp the wrong `__typename`.
    // Plain open unions prefer bare shared leaves so Int equal to an enum key
    // is not rewritten. Status / property-discriminator unions bind conflicting
    // remaps per keyed value (`$status` or `$.discField`).
    const mergeExpand: boolean | 'flat' = expandPlainUnions === false ? false : 'flat';
    const preferBareSharedLeaves = !statusExtras && !discTypename;
    const discInfo = !statusExtras ? getDiscriminatorInfo(named) : null;
    const keyedMappings = statusExtras
      ? getStatusCodeTypeNameMappings(named)
      : discInfo
        ? discInfo.mapping.map(([json, typeName]) => ({
            statusCode: String(json),
            typeName,
          }))
        : [];
    const keyedMatchLeft = statusExtras
      ? '$status'
      : discInfo
        ? connectorsJsonKeyPath(discInfo.field, { rootDollar: true })
        : '';
    const wrapperKeys = new Set<string>();
    const noteWrapperKeys = (
      member: (typeof members)[number],
      fields: Map<string, string>,
    ): void => {
      const memberFields =
        isObjectType(member) || isInterfaceType(member) ? member.getFields() : {};
      for (const key of fields.keys()) {
        const mf = memberFields[key];
        if (
          mf &&
          ((mf.extensions as { meshConnectCycleBroken?: boolean } | undefined)
            ?.meshConnectCycleBroken === true ||
            !!unwrapType(mf.type).extensions?.[MESH_CONNECT_CYCLE_WRAPPER_EXT])
        ) {
          wrapperKeys.add(key);
        }
      }
    };
    const buildMemberFieldMaps = (leafOnly: boolean) => {
      const byMember: Array<{ typeName: string; fields: Map<string, string> }> = [];
      for (const member of members) {
        const part = buildSelectionForType(member, {
          ...nestedOpts,
          depth: depth + 1,
          leavesOnly: leafOnly,
          expandPlainUnions: mergeExpand,
        });
        if (!part) continue;
        const fields = new Map(extractTopLevelSelectionFields(part));
        noteWrapperKeys(member, fields);
        byMember.push({
          typeName: member.name,
          fields,
        });
      }
      return byMember;
    };
    const mergeMemberMaps = (
      byMember: Array<{ typeName: string; fields: Map<string, string> }>,
    ): Map<string, string> => {
      if (keyedMappings.length && keyedMatchLeft) {
        return mergeStatusUnionMemberFields(byMember, keyedMappings, keyedMatchLeft);
      }
      const merged = new Map<string, string>();
      for (const m of byMember) {
        for (const [key, block] of m.fields) {
          mergeUnionMemberFieldBlock(merged, key, block, preferBareSharedLeaves);
        }
      }
      return merged;
    };
    const merged = mergeMemberMaps(buildMemberFieldMaps(false));
    const typenamePrefix = statusExtras?.typenameSelection || discTypename || '';
    const mergedSelection = [typenamePrefix, ...merged.values()].filter(Boolean).join('\n');
    if (!mergedSelection) {
      // No expandable member fields (and no typename bake): empty selection becomes `$` at attach.
      return '';
    }
    if (compactSelectionLength(mergedSelection) > limit.maxLength) {
      // Prefer dropping cycle-wrapper nests before typename-only / leavesOnly fallback
      // so ordinary member fields that still fit stay mapped.
      if (wrapperKeys.size) {
        const withoutWrappers = [
          typenamePrefix,
          ...[...merged.entries()]
            .filter(([key]) => !wrapperKeys.has(key))
            .map(([, block]) => block),
        ]
          .filter(Boolean)
          .join('\n');
        if (
          withoutWrappers &&
          compactSelectionLength(withoutWrappers) <= limit.maxLength &&
          withoutWrappers !== typenamePrefix
        ) {
          return withoutWrappers;
        }
      }
      // Prefer `__typename` bake alone over `$` so status unions stay Connectors-native
      // after `@statusCodeTypeName` is stripped (no Mesh runtime fallback).
      if (limit.overLimit === 'passthrough') {
        warnConnectSelectionPassthrough(limit, named.name);
        return typenamePrefix;
      }
      if (!leavesOnly) {
        const leafMerged = mergeMemberMaps(buildMemberFieldMaps(true));
        const leafSelection = [typenamePrefix, ...leafMerged.values()].filter(Boolean).join('\n');
        if (
          leafSelection &&
          compactSelectionLength(leafSelection) <= limit.maxLength &&
          leafSelection !== typenamePrefix
        ) {
          return leafSelection;
        }
      }
      return typenamePrefix;
    }
    return mergedSelection;
  }
  if (!isObjectType(named) && !isInterfaceType(named)) {
    return '';
  }
  const fields = { ...named.getFields() };
  // Interface + property discriminator: exclusive implementor fields go in the abstract
  // spread branches (Router requires literal `__typename` in each arm). Shared interface
  // fields stay outside the spread.
  const discInfo = isInterfaceType(named) ? getDiscriminatorInfo(named) : null;
  const exclusiveFieldsByType: Record<string, string> = {};
  const exclusiveFieldNames = new Set<string>();
  if (discInfo && isInterfaceType(named)) {
    for (const impl of implementations) {
      const implNamed = unwrapType(impl);
      if (!isObjectType(implNamed)) continue;
      const exclusiveLines: string[] = [];
      for (const rawImplFieldName of Object.keys(implNamed.getFields())) {
        const implFieldName = String(rawImplFieldName);
        if (named.getFields()[implFieldName] || skipFields.has(implFieldName)) continue;
        exclusiveFieldNames.add(implFieldName);
        const implField = implNamed.getFields()[implFieldName];
        const implExt = ((implField.extensions as any)?.directives || {}) as Record<
          string,
          Array<{ field?: string }> | undefined
        >;
        const rrf =
          implExt.resolveRootField?.[0]?.field ||
          implField.astNode?.directives
            ?.find(d => d.name.value === 'resolveRootField')
            ?.arguments?.find(a => a.name.value === 'field');
        let jsonName: string | undefined;
        if (typeof rrf === 'string') jsonName = rrf;
        else if (rrf && 'value' in rrf) {
          const v = (rrf as any).value;
          jsonName = v?.value ?? v;
        }
        const jsonPath =
          jsonName && jsonName !== implFieldName ? connectorsJsonKeyPath(jsonName) : implFieldName;
        exclusiveLines.push(
          jsonName && jsonName !== implFieldName ? `${implFieldName}: ${jsonPath}` : implFieldName,
        );
      }
      if (exclusiveLines.length) {
        exclusiveFieldsByType[implNamed.name] = exclusiveLines.join(' ');
      }
    }
  } else if (isInterfaceType(named)) {
    // No discriminator: keep legacy flatten of implementor-only fields into the selection.
    for (const impl of implementations) {
      const implNamed = unwrapType(impl);
      if (!isObjectType(implNamed)) continue;
      Object.assign(fields, implNamed.getFields());
    }
  }
  const lines: string[] = [];
  /** Line indexes from Connect cycle-wrapper nests (prefer dropping these under maxLength). */
  const cycleWrapperLineIndexes = new Set<number>();
  /**
   * True when an object/interface/union field was omitted because nested
   * expansion returned empty (visit budget / cycle / unresolved). Under
   * default `passthrough` that yields a mid-type truncated map (e.g. FHIR
   * `Patient.meta.extension…` burns the budget before `name`) - prefer a
   * `leavesOnly` rebuild over shipping the partial selection.
   */
  let omittedObjectFields = false;
  // Non-interface (or no disc) object types may still carry @discriminator - emit spread first.
  if (!discInfo) {
    const discTypename = buildDiscriminatorTypenameSelection(named);
    if (discTypename) {
      lines.push(discTypename);
    }
  }
  // Sibling GraphQL field names to exclude from `$->entries` (Mesh `@dictionary` semantics).
  const dictionaryExcludeKeys = Object.keys(fields)
    .map(String)
    .filter(n => !n.startsWith('__'));
  for (const rawFieldName of Object.keys(fields)) {
    const fieldName = String(rawFieldName);
    if (skipFields.has(fieldName) || fieldName.startsWith('__')) {
      continue;
    }
    if (exclusiveFieldNames.has(fieldName)) {
      continue;
    }
    const field = fields[fieldName];
    const directiveExt = ((field.extensions as any)?.directives || {}) as Record<
      string,
      Array<{ field?: string }> | undefined
    >;
    const fieldDirectives = (field.astNode?.directives || []).map(d => d.name.value);
    // Mesh `@dictionary` (additionalProperties) → Connectors `$->entries->filter(...)`.
    if (Boolean(directiveExt.dictionary?.length) || fieldDirectives.includes('dictionary')) {
      if (leavesOnly) {
        continue;
      }
      const filters = dictionaryExcludeKeys
        .map(k => `->filter(@.key->ne(${JSON.stringify(k)}))`)
        .join('');
      let valueSel = '';
      const entryType = unwrapType(field.type);
      if (isObjectType(entryType)) {
        const valueField = entryType.getFields().value;
        if (valueField) {
          valueSel = buildSelectionForType(valueField.type, {
            ...nestedOpts,
            depth: depth + 1,
          });
        }
      }
      if (valueSel) {
        lines.push(
          wrapFieldSubselection(
            `${fieldName}: $->entries${filters}`,
            `key\n${wrapFieldSubselection('value', valueSel)}`,
          ),
        );
      } else {
        lines.push(wrapFieldSubselection(`${fieldName}: $->entries${filters}`, 'key\nvalue'));
      }
      continue;
    }
    const extDirectiveNames = Object.keys(directiveExt);
    if (fieldDirectives.includes('connect') || extDirectiveNames.includes('connect')) {
      continue;
    }
    // `@resolveRoot` → virtual `@connect(selection: "$")` on the field (finalize step).
    // Skip here so parent `$` passthrough keeps the scalar/object root intact.
    if (Boolean(directiveExt.resolveRoot?.length) || fieldDirectives.includes('resolveRoot')) {
      continue;
    }
    // Entity ref: OpenAPI/HATEOAS links (`meshEntityRef`) or inferred FK
    // (`supplierId` + resolvable `Supplier`) → stub instead of inlining the tree.
    // https://www.apollographql.com/docs/graphos/connectors/entities/across-subgraphs
    // Cycle wrappers must not read the process-wide entity-ref registry under a
    // colliding type name from an earlier load (e.g. stale `User_friends.name`).
    const ownerIsCycleWrapper = !!named.extensions?.[MESH_CONNECT_CYCLE_WRAPPER_EXT];
    let entityRef =
      ((field.extensions as any)?.meshEntityRef as Record<string, string> | undefined) ||
      (ownerIsCycleWrapper ? undefined : getMeshEntityRef(named.name, fieldName));
    if (!entityRef && !ownerIsCycleWrapper && isObjectType(named)) {
      for (const iface of named.getInterfaces()) {
        entityRef = getMeshEntityRef(iface.name, fieldName);
        if (entityRef) break;
      }
    }
    const fieldNamedEarly = unwrapType(field.type);
    // Cycle wrappers can collide with a process-wide entity registry name from
    // an earlier load; never infer an entity stub for a generated wrapper.
    const fieldIsCycleWrapper =
      !!fieldNamedEarly.extensions?.[MESH_CONNECT_CYCLE_WRAPPER_EXT] ||
      (field.extensions as { meshConnectCycleBroken?: boolean } | undefined)
        ?.meshConnectCycleBroken === true;
    if (omitCycleWrappers && fieldIsCycleWrapper) {
      continue;
    }
    if (
      !entityRef &&
      !fieldIsCycleWrapper &&
      (isObjectType(fieldNamedEarly) || isInterfaceType(fieldNamedEarly)) &&
      isMeshEntityType(fieldNamedEarly.name)
    ) {
      const keyFields = getMeshEntityKeyFields(fieldNamedEarly.name) || ['id'];
      const parentNames = Object.keys(fields)
        .map(String)
        .filter(name => {
          const fkNamed = unwrapType(fields[name].type);
          return isScalarType(fkNamed) || isEnumType(fkNamed);
        });
      entityRef = inferEntityRefFromParentFkNames(parentNames, fieldName, keyFields);
    }
    if (entityRef && Object.keys(entityRef).length) {
      // Apollo entity references need a string-literal `__typename` plus key fields:
      // `supplier: { __typename: $("Supplier") id: supplierId }`
      lines.push(formatEntityStubSelection(fieldName, unwrapType(field.type).name, entityRef));
      continue;
    }
    // `@resolveRootField(field: "foo-bar")` → GraphQL `foo_bar` from JSON `foo-bar`
    const resolveRootField =
      directiveExt.resolveRootField?.[0]?.field ||
      field.astNode?.directives
        ?.find(d => d.name.value === 'resolveRootField')
        ?.arguments?.find(a => a.name.value === 'field');
    let jsonName: string | undefined;
    if (typeof resolveRootField === 'string') {
      jsonName = resolveRootField;
    } else if (resolveRootField && 'value' in resolveRootField) {
      const v = (resolveRootField as any).value;
      jsonName = v?.value ?? v;
    }
    // Federation Connectors: safe idents are bare paths; hyphenated/odd keys use `$->get("…")`
    // (Router's selection parser returns `nom::Eof` on `$["…"]`; a bare `"patent-id"` is a literal).
    const jsonPath =
      jsonName && jsonName !== fieldName ? connectorsJsonKeyPath(jsonName) : fieldName;
    const aliasPrefix =
      jsonName && jsonName !== fieldName ? `${fieldName}: ${jsonPath}` : fieldName;
    const fieldNamed = unwrapType(field.type);
    // Response enums: JSON value → GraphQL enum name via `->match` (Apollo has no `@enum`).
    if (isEnumType(fieldNamed)) {
      const pairs = getEnumNameToJsonRemap(fieldNamed);
      if (pairs.length) {
        // Keep JSON literal types (0 not "0") so `$x->match` compares correctly.
        // List-valued enums need one `->map` per wrapper (`[30]` → `["_30"]`).
        lines.push(
          `${fieldName}: ${wrapResponseFieldExprWithEnumMatch(
            jsonPath,
            fieldNamed,
            outputListDepth(field.type),
          )}`,
        );
        continue;
      }
    }
    const isObjectLike =
      isObjectType(fieldNamed) || isInterfaceType(fieldNamed) || isUnionType(fieldNamed);
    const isListLike =
      isListType(field.type) || (isNonNullType(field.type) && isListType(field.type.ofType));
    if (isObjectLike || isListLike) {
      // Past soft depth: still emit scalar/enum lists; omit object-like nests (Router rejects
      // bare object names without `{ … }` subselection).
      if (leavesOnly && isObjectLike) {
        continue;
      }
      const nested = buildSelectionForType(field.type, { ...nestedOpts, depth: depth + 1 });
      if (nested) {
        if (fieldIsCycleWrapper) {
          cycleWrapperLineIndexes.add(lines.length);
        }
        lines.push(wrapFieldSubselection(aliasPrefix, nested));
      } else if (isObjectLike) {
        // Empty object/interface/union expansion (cycle / budget / unresolved): omit -
        // a bare object name is invalid Connectors selection on Router.
        if (!leavesOnly) {
          omittedObjectFields = true;
        }
      } else {
        // List of scalars/enums - emit the field with no subselection.
        lines.push(aliasPrefix);
      }
    } else {
      lines.push(aliasPrefix);
    }
  }
  if (discInfo) {
    const spread = buildDiscriminatorAbstractSpread(named, exclusiveFieldsByType);
    if (spread) {
      lines.push(spread);
    }
  }
  // Newlines + indent for readable SDL `"""` blocks (Connectors accepts spaces too).
  // Prefer-block AST attach (loaders) avoids `\n` escapes in `printSchemaWithDirectives`.
  const joined = lines.join('\n');
  // Only rebuild when the visit budget was exhausted. Cycle-only omission
  // (`Root.recursive: Root`) must keep successful sibling nests (e.g.
  // `profile.address.city`) - a softDepth-0 leavesOnly rebuild would drop them.
  if (
    limit.visitBudgetExhausted &&
    omittedObjectFields &&
    !leavesOnly &&
    limit.overLimit === 'passthrough' &&
    depth === 0
  ) {
    // Mid-type truncate under passthrough (visit budget burned on deep nests).
    // Rebuild with soft-depth leavesOnly so sibling scalars/objects (FHIR `name`)
    // survive; `$` only when that also yields nothing.
    return rebuildSelectionLeavesOnly(type, {
      skipFields,
      implementations,
      limit,
      visited,
      depth,
    });
  }
  if (compactSelectionLength(joined) > limit.maxLength) {
    // Prefer dropping cycle-wrapper nests over softDepth / leavesOnly rebuilds that
    // would also omit unrelated sibling objects that previously fitted.
    if (!leavesOnly && !omitCycleWrappers && cycleWrapperLineIndexes.size) {
      const withoutWrappers = lines.filter((_, i) => !cycleWrapperLineIndexes.has(i)).join('\n');
      if (withoutWrappers && compactSelectionLength(withoutWrappers) <= limit.maxLength) {
        return withoutWrappers;
      }
    }
    // Descendant wrappers (nested under ordinary fields) leave no direct index.
    // Retry once with wrapper nests omitted at every depth before leavesOnly/`$`.
    if (!leavesOnly && !omitCycleWrappers) {
      const withoutNestedWrappers = buildSelectionForType(type, {
        ...options,
        omitCycleWrappers: true,
        depth,
        visited,
      });
      if (
        withoutNestedWrappers &&
        compactSelectionLength(withoutNestedWrappers) <= limit.maxLength
      ) {
        return withoutNestedWrappers;
      }
    }
    if (limit.overLimit === 'passthrough') {
      // Prefer leavesOnly rebuild before `$` so Router keeps scalar leaf maps.
      if (!leavesOnly) {
        const leafSel = rebuildSelectionLeavesOnly(type, {
          skipFields,
          implementations,
          limit,
          visited,
          depth,
        });
        if (leafSel) {
          return leafSel;
        }
      }
      // Caller attaches `$` - Hive raw JSON; not Router-safe for object types.
      warnConnectSelectionPassthrough(limit, named.name);
      return '';
    }
    // Scalar/enum leaves under the cap when possible.
    // Use `visited` (not `nextVisited`) so this type can be re-entered for the rebuild.
    if (!leavesOnly) {
      return buildSelectionForType(type, {
        ...childOpts,
        depth,
        leavesOnly: true,
      });
    }
    return '';
  }
  return joined;
}

/**
 * Retry selection expand with `overLimit: 'leavesOnly'` after passthrough
 * truncated mid-type. Uses softDepth 0 so immediate child objects keep their
 * scalar leaves (FHIR `name { family given }`) while deeper nests are skipped -
 * softDepth ≥ 1 still expands `meta.extension…` enough to blow maxLength and
 * fall through to root-scalar-only (dropping `name` / `subject`).
 */
function rebuildSelectionLeavesOnly(
  type: GraphQLOutputType,
  opts: {
    skipFields: Set<string>;
    implementations: ReadonlyArray<GraphQLOutputType>;
    limit: ResolvedConnectSelectionLimit;
    visited: ReadonlySet<string>;
    depth: number;
  },
): string {
  const prevOverLimit = opts.limit.overLimit;
  const prevVisits = opts.limit.passthroughVisits;
  const prevExhausted = opts.limit.visitBudgetExhausted;
  const prevSoftDepth = opts.limit.softDepth;
  opts.limit.overLimit = 'leavesOnly';
  opts.limit.passthroughVisits = 0;
  opts.limit.visitBudgetExhausted = false;
  opts.limit.softDepth = 0;
  try {
    const leafSel = buildSelectionForType(type, {
      skipFields: opts.skipFields,
      implementations: opts.implementations,
      limit: opts.limit,
      visited: opts.visited,
      depth: opts.depth,
      leavesOnly: false,
    });
    if (leafSel) {
      return leafSel;
    }
    const named = unwrapType(type);
    if (isObjectType(named) || isInterfaceType(named) || isUnionType(named)) {
      warnConnectSelectionPassthrough(opts.limit, named.name);
    }
    return '';
  } finally {
    opts.limit.overLimit = prevOverLimit;
    opts.limit.passthroughVisits = prevVisits;
    opts.limit.visitBudgetExhausted = prevExhausted;
    opts.limit.softDepth = prevSoftDepth;
  }
}

/**
 * Advance `i` past a quoted string starting at `s[i]` (`"` / `'`), honoring `\`.
 * Returns the index of the closing quote (or `s.length - 1` if unclosed).
 */
function skipQuotedSelectionString(s: string, i: number): number {
  const quote = s[i];
  i++;
  while (i < s.length) {
    if (s[i] === '\\' && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (s[i] === quote) {
      return i;
    }
    i++;
  }
  return s.length - 1;
}

/**
 * Index of the matching closer for `{` / `(` / `[` at `open`, skipping quotes.
 * Returns -1 when unbalanced.
 */
function findMatchingSelectionCloser(s: string, open: number): number {
  const openCh = s[open];
  const closeCh = openCh === '{' ? '}' : openCh === '(' ? ')' : openCh === '[' ? ']' : '';
  if (!closeCh) {
    return -1;
  }
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedSelectionString(s, i);
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** True when a field block is a Connectors abstract-type / spread expression. */
function isAbstractSpreadSelectionBlock(block: string): boolean {
  return block.trimStart().startsWith('...');
}

/**
 * Index of a field-body `{` at paren/bracket depth 0 (skips quotes). Returns -1
 * when the only braces sit inside `->match([...])` / call arguments.
 */
function indexOfFieldSubselectionBrace(block: string): number {
  let depthParen = 0;
  let depthBracket = 0;
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedSelectionString(block, i);
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{' && depthParen === 0 && depthBracket === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Body inside the outermost field `{ … }` subselection, or undefined if leaf.
 * Ignores braces inside quoted strings and inside `()` / `[]` (match args).
 */
function extractFieldSubselectionBody(block: string): string | undefined {
  // Abstract spreads are atomic — never treat their match `{ … }` arms as a field body.
  if (isAbstractSpreadSelectionBlock(block)) {
    return undefined;
  }
  const open = indexOfFieldSubselectionBrace(block);
  if (open < 0) {
    return undefined;
  }
  const close = findMatchingSelectionCloser(block, open);
  if (close < 0) {
    return undefined;
  }
  return block.slice(open + 1, close).trim();
}

/**
 * Collapse whitespace for selection equality, preserving spaces inside quotes
 * so enum remaps for JSON values like `" a"` vs `"  a"` stay distinct.
 */
function normalizeSelectionBlock(block: string): string {
  let out = '';
  let i = 0;
  while (i < block.length) {
    const ch = block[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < block.length) {
        if (block[i] === '\\' && i + 1 < block.length) {
          out += block[i] + block[i + 1];
          i += 2;
          continue;
        }
        out += block[i];
        if (block[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      while (i < block.length && /\s/.test(block[i])) i++;
      if (out.length > 0 && out[out.length - 1] !== ' ') {
        out += ' ';
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out.trim();
}

function selectionBlockHasValueTransform(block: string): boolean {
  return /->(?:match|map)\(/.test(block);
}

/** RHS of `key: expr` (or the bare path when there is no colon). */
function selectionFieldRhs(block: string): string {
  let i = 0;
  while (i < block.length && /\s/.test(block[i])) i++;
  if (block[i] === '"' || block[i] === "'") {
    i = skipQuotedSelectionString(block, i) + 1;
  } else {
    while (i < block.length && /[A-Za-z0-9_]/.test(block[i])) i++;
  }
  while (i < block.length && /\s/.test(block[i])) i++;
  if (block[i] === ':') {
    return block.slice(i + 1).trim();
  }
  return block.trim();
}

/**
 * Qualify a status-match arm so Hive reads a field / nest from the response root.
 * Bare `code` or `detail { id }` are literals in match values; `$.code` /
 * `$.detail { id }` project from the HTTP body.
 */
function qualifyStatusMatchRhs(rhs: string): string {
  const t = rhs.trim();
  if (!t || t.startsWith('$') || t.startsWith('@') || t.startsWith('{') || t.startsWith('(')) {
    return t;
  }
  if (t.startsWith('"') || t.startsWith("'")) {
    const end = skipQuotedSelectionString(t, 0);
    if (end > 0) {
      const lit = t.slice(0, end + 1);
      const rest = t.slice(end + 1).trimStart();
      return `$[${lit}]${rest}`;
    }
  }
  if (/^[A-Za-z_]/.test(t)) {
    return `$.${t}`;
  }
  return t;
}

function statusCodeMatchKey(code: string): string {
  const asNum = Number(code);
  return Number.isFinite(asNum) && String(asNum) === code ? String(asNum) : JSON.stringify(code);
}

/**
 * When status-union members disagree on a shared field (e.g. enum remap vs bare
 * Int), bind each status code to that member's RHS so overlapping JSON values
 * stay correct for every mapped member.
 */
function buildStatusAwareFieldBlock(
  fieldKey: string,
  byTypeName: Map<string, string>,
  mappings: Array<{ statusCode: string; typeName: string }>,
  matchLeft = '$status',
): string {
  const blocks = [...byTypeName.values()];
  if (blocks.length === 0) {
    return fieldKey;
  }
  if (
    blocks.length === 1 ||
    blocks.every(b => normalizeSelectionBlock(b) === normalizeSelectionBlock(blocks[0]))
  ) {
    return blocks[0];
  }
  const arms: string[] = [];
  let defaultRhs: string | undefined;
  for (const m of mappings) {
    const block = byTypeName.get(m.typeName);
    if (!block) continue;
    const rhs = qualifyStatusMatchRhs(selectionFieldRhs(block));
    if (m.statusCode === 'default') {
      defaultRhs = rhs;
      continue;
    }
    arms.push(`[${statusCodeMatchKey(m.statusCode)}, ${rhs}]`);
    if (defaultRhs == null) {
      defaultRhs = rhs;
    }
  }
  if (!arms.length) {
    return blocks[0];
  }
  const fallback = defaultRhs ?? qualifyStatusMatchRhs(selectionFieldRhs(blocks[0]));
  const lhs = /^[A-Za-z_][\w]*$/.test(fieldKey) ? fieldKey : JSON.stringify(fieldKey);
  return `${lhs}: ${matchLeft}->match(${arms.join(', ')}, [@, ${fallback}])`;
}

/**
 * Merge per-member field maps for a status-code or property-discriminator union.
 * Compatible nests merge recursively; conflicting leaf remaps become
 * `$status->match` / `$.disc->match` arms.
 */
function mergeStatusUnionMemberFields(
  byMember: Array<{ typeName: string; fields: Map<string, string> }>,
  mappings: Array<{ statusCode: string; typeName: string }>,
  matchLeft = '$status',
): Map<string, string> {
  const keys = new Set<string>();
  for (const m of byMember) {
    for (const key of m.fields.keys()) {
      keys.add(key);
    }
  }
  const merged = new Map<string, string>();
  for (const key of keys) {
    const byTypeName = new Map<string, string>();
    for (const m of byMember) {
      const block = m.fields.get(key);
      if (block) {
        byTypeName.set(m.typeName, block);
      }
    }
    if (byTypeName.size === 0) continue;
    const blocks = [...byTypeName.values()];
    if (
      blocks.length === 1 ||
      blocks.every(b => normalizeSelectionBlock(b) === normalizeSelectionBlock(blocks[0]))
    ) {
      merged.set(key, blocks[0]);
      continue;
    }
    const bodies = blocks.map(b => extractFieldSubselectionBody(b));
    if (bodies.every(b => b != null)) {
      const nestedByMember = byMember
        .map(m => {
          const block = m.fields.get(key);
          if (!block) return null;
          const body = extractFieldSubselectionBody(block);
          if (body == null) return null;
          return {
            typeName: m.typeName,
            fields: new Map(extractTopLevelSelectionFields(body)),
          };
        })
        .filter((m): m is { typeName: string; fields: Map<string, string> } => m != null);
      const nestedMerged = mergeStatusUnionMemberFields(nestedByMember, mappings, matchLeft);
      const prefixEnd = indexOfFieldSubselectionBrace(blocks[0]);
      const prefix = blocks[0].slice(0, prefixEnd < 0 ? blocks[0].length : prefixEnd).trimEnd();
      merged.set(key, wrapFieldSubselection(prefix, [...nestedMerged.values()].join('\n')));
      continue;
    }
    merged.set(key, buildStatusAwareFieldBlock(key, byTypeName, mappings, matchLeft));
  }
  return merged;
}

/**
 * Merge one member field block into a shared map for plain-union flatten.
 * Compatible nested selections merge recursively. When
 * `preferBareSharedLeaves` is true (plain open unions), remapped-vs-bare
 * shared leaves prefer bare so an Int equal to an enum match key is not
 * rewritten. Status / discriminator merges pass false (first-wins). Residual
 * abstract-spread conflicts keep the first expression only.
 */
function mergeUnionMemberFieldBlock(
  merged: Map<string, string>,
  key: string,
  block: string,
  preferBareSharedLeaves = false,
): void {
  const existing = merged.get(key);
  if (!existing) {
    merged.set(key, block);
    return;
  }
  if (normalizeSelectionBlock(existing) === normalizeSelectionBlock(block)) {
    return;
  }
  // Abstract spreads are atomic: keep the first complete expression only.
  if (
    key === '...' ||
    isAbstractSpreadSelectionBlock(existing) ||
    isAbstractSpreadSelectionBlock(block)
  ) {
    return;
  }
  const existingBody = extractFieldSubselectionBody(existing);
  const incomingBody = extractFieldSubselectionBody(block);
  if (existingBody != null && incomingBody != null) {
    const nestedMerged = new Map<string, string>();
    for (const [nestedKey, nestedBlock] of extractTopLevelSelectionFields(existingBody)) {
      mergeUnionMemberFieldBlock(nestedMerged, nestedKey, nestedBlock, preferBareSharedLeaves);
    }
    for (const [nestedKey, nestedBlock] of extractTopLevelSelectionFields(incomingBody)) {
      mergeUnionMemberFieldBlock(nestedMerged, nestedKey, nestedBlock, preferBareSharedLeaves);
    }
    const prefixEnd = indexOfFieldSubselectionBrace(existing);
    const prefix = existing.slice(0, prefixEnd < 0 ? existing.length : prefixEnd).trimEnd();
    merged.set(key, wrapFieldSubselection(prefix, [...nestedMerged.values()].join('\n')));
    return;
  }
  // Prefer bare leaf over remapped leaf only on plain open unions. Nested
  // object bodies are not "bare" Int passthrough and must not wipe `->match`.
  if (
    preferBareSharedLeaves &&
    existingBody == null &&
    incomingBody == null &&
    selectionBlockHasValueTransform(existing) &&
    !selectionBlockHasValueTransform(block)
  ) {
    merged.set(key, block);
  }
}

/**
 * Split a Connectors selection into top-level field blocks, preserving nested `{ … }`
 * and multiline abstract spreads. Brace/paren counts ignore quoted strings.
 */
function extractTopLevelSelectionFields(selection: string): Array<[string, string]> {
  const fields: Array<[string, string]> = [];
  const lines = selection.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed === '{' || trimmed === '}') {
      i++;
      continue;
    }
    const key = trimmed.split(/[\s:{]/)[0];
    let block = line;
    // Quote-aware nesting: `{…}`, `(…)`, `[…]` so `->match(` spreads stay one block.
    const nestingDelta = (text: string): number => {
      let delta = 0;
      for (let j = 0; j < text.length; j++) {
        const ch = text[j];
        if (ch === '"' || ch === "'") {
          j = skipQuotedSelectionString(text, j);
          continue;
        }
        if (ch === '{' || ch === '(' || ch === '[') delta++;
        else if (ch === '}' || ch === ')' || ch === ']') delta--;
      }
      return delta;
    };
    let depth = nestingDelta(line);
    i++;
    while (depth > 0 && i < lines.length) {
      block += '\n' + lines[i];
      depth += nestingDelta(lines[i]);
      i++;
    }
    if (key) {
      fields.push([key, block]);
    }
  }
  return fields;
}

/**
 * True when a loader `queryParams` option value is a plain static default
 * (not `{env.X}` / `$env.X` interpolation).
 */
export function isStaticQueryParamOptionValue(
  value: string | number | boolean | undefined,
): value is string | number | boolean {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return true;
  }
  return typeof value === 'string' && !/[{$]/.test(value);
}

/**
 * Install loader `queryParams` static overlaps as GraphQL arg defaults so
 * omitting the arg still sends the configured value after the key is removed
 * from `@source`.
 */
export function applyStaticQueryParamArgDefaults(
  operations: ReadonlyArray<{
    queryParamArgMap?: Record<string, string>;
    argTypeMap?: Record<string, string | JSONSchemaObject>;
  }>,
  queryParams?: Record<string, string | number | boolean>,
): void {
  if (!queryParams || !Object.keys(queryParams).length) {
    return;
  }
  for (const op of operations) {
    const map = op.queryParamArgMap;
    if (!map) continue;
    op.argTypeMap = op.argTypeMap || {};
    for (const [paramName, argName] of Object.entries(map)) {
      if (!(paramName in queryParams)) continue;
      const value = queryParams[paramName];
      if (!isStaticQueryParamOptionValue(value)) continue;
      const existing = op.argTypeMap[argName];
      if (typeof existing === 'object' && existing && existing.default !== undefined) {
        continue;
      }
      if (typeof existing === 'string') {
        // Keep $ref + sibling default; dereferenceObject merges siblings onto a
        // shallow copy so the shared target schema is not mutated.
        op.argTypeMap[argName] = { $ref: existing, default: value } as JSONSchemaObject;
      } else if (typeof existing === 'object' && existing) {
        op.argTypeMap[argName] = { ...existing, default: value };
      } else {
        op.argTypeMap[argName] = { type: 'string', default: value };
      }
    }
  }
}

/**
 * Static loader `queryParams` keys stripped from `@source` because some other
 * operation maps them must still appear on operations that do not map the key.
 * Append `$()` literals onto that operation's connect queryParams selection.
 */
export function mergeUnmappedStaticQueryParams(
  selection: string | undefined,
  queryParams: Record<string, string | number | boolean> | undefined,
  queryParamArgMap: Record<string, string> | undefined,
): string | undefined {
  if (!queryParams || !Object.keys(queryParams).length) {
    return selection;
  }
  const extras: string[] = [];
  for (const [key, value] of Object.entries(queryParams)) {
    if (queryParamArgMap && key in queryParamArgMap) continue;
    if (!isStaticQueryParamOptionValue(value)) continue;
    extras.push(`  ${formatQueryParamKey(key)}: $(${JSON.stringify(value)})`);
  }
  if (!extras.length) {
    return selection;
  }
  if (!selection) {
    return `{\n${extras.join('\n')}\n}`;
  }
  const trimmed = selection.trim();
  if (trimmed === '$args' || trimmed === '{$args}') {
    // Keep arg spread and append static literals the shared `@source` no longer has.
    return `{\n  $args\n${extras.join('\n')}\n}`;
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).replace(/\s*$/, '');
    const body = inner.trim().length
      ? `${inner.replace(/\s*$/, '')}\n${extras.join('\n')}`
      : extras.join('\n');
    return `{\n${body}\n}`;
  }
  // Single-line mappings: wrap with object literal + extras.
  return `{\n  ${trimmed}\n${extras.join('\n')}\n}`;
}

export function buildConnectHttpArgs(opts: {
  httpMethod: string;
  path: string;
  headers?: Record<string, string> | [string, string][];
  /** Loader-wide / source-level headers - used to keep conflicting JSON defaults. */
  sourceHeaders?: Record<string, string> | [string, string][];
  queryParamArgMap?: Record<string, string>;
  queryStringOptionsByParam?: Record<
    string,
    | { arrayFormat?: string; destructObject?: boolean; [key: string]: unknown }
    | Record<string, unknown>
  >;
  argTypeMap?: Record<string, { type?: string }>;
  queryStringOptions?: { allowDots?: boolean; arrayFormat?: string; jsonStringify?: boolean };
  bodySelection?: string;
  /** Loader-wide queryParams — static unmapped keys are merged onto this op. */
  loaderQueryParams?: Record<string, string | number | boolean>;
}): Record<string, unknown> {
  const method = opts.httpMethod.toUpperCase();
  const http: Record<string, unknown> = {
    [method]: toConnectPathTemplate(opts.path),
  };
  const headers = headersToConnectMappings(opts.headers, opts.sourceHeaders);
  if (headers) {
    http.headers = headers;
  }
  const queryParams = mergeUnmappedStaticQueryParams(
    buildQueryParamsSelection(
      opts.queryParamArgMap,
      opts.queryStringOptionsByParam,
      opts.argTypeMap,
      opts.queryStringOptions,
    ),
    opts.loaderQueryParams,
    opts.queryParamArgMap,
  );
  if (queryParams) {
    http.queryParams = queryParams;
  }
  if (opts.bodySelection && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    http.body = opts.bodySelection;
  }
  return http;
}

/**
 * Infer `@connect(http.body:)` from Mesh operation request config.
 * When both `requestSchema`/`input` and `requestBaseBody` exist, bake base literals
 * into the body selection and spread `$args.input` so input overrides (Mesh merge).
 */
export function inferBodySelection(operationConfig: JSONSchemaOperationConfig): string | undefined {
  if (!('path' in operationConfig)) {
    return undefined;
  }
  const httpOp = operationConfig as JSONSchemaHTTPJSONOperationConfig;
  const method = (httpOp.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return undefined;
  }
  const hasInput =
    httpOp.requestTypeName || httpOp.requestSample != null || httpOp.requestSchema != null;
  const baseBody =
    httpOp.requestBaseBody != null &&
    typeof httpOp.requestBaseBody === 'object' &&
    !Array.isArray(httpOp.requestBaseBody)
      ? (httpOp.requestBaseBody as Record<string, unknown>)
      : null;
  if (hasInput && baseBody && Object.keys(baseBody).length) {
    const lines: string[] = [];
    for (const [key, value] of Object.entries(baseBody)) {
      const keyOut = /^[A-Za-z_][\w]*$/.test(key) ? key : JSON.stringify(key);
      lines.push(`  ${keyOut}: $(${JSON.stringify(value)})`);
    }
    // Spread last so GraphQL `input` overrides fixed base keys (Mesh `{...base,...input}`).
    lines.push(`  ...$args.input`);
    return `{\n${lines.join('\n')}\n}`;
  }
  // Conventional Mesh/OpenAPI request arg is `input`; Connectors body maps from it.
  if (hasInput) {
    return `$args.input`;
  }
  if (httpOp.requestBaseBody != null) {
    return `$(${JSON.stringify(httpOp.requestBaseBody)})`;
  }
  // OpenAPI 2 `in: formData` → flat args + explicit body field map (Wiki math check, …).
  const formDataArgMap = httpOp.formDataArgMap;
  if (formDataArgMap && Object.keys(formDataArgMap).length > 0) {
    const lines: string[] = [];
    for (const [paramName, argName] of Object.entries(formDataArgMap)) {
      const keyOut = /^[A-Za-z_][\w]*$/.test(paramName) ? paramName : JSON.stringify(paramName);
      lines.push(`  ${keyOut}: $args.${argName}`);
    }
    return `{\n${lines.join('\n')}\n}`;
  }
  return undefined;
}

/**
 * Walk an input type for `@resolveRootField` and enum remaps and build an explicit
 * Connectors body subselection:
 * `$args.input { "product-name": product_name terms: terms->match(...) }`.
 * Returns undefined when no remaps exist (bare `$args.input` is enough).
 */
export function buildInputBodySelection(
  inputType: GraphQLInputType,
  depth = 0,
): string | undefined {
  if (depth > 4) return undefined;
  let t: GraphQLInputType = inputType;
  while (isNonNullType(t) || isListType(t)) {
    t = t.ofType as GraphQLInputType;
  }
  if (!isInputObjectType(t)) return undefined;
  const lines: string[] = [];
  let hasRemap = false;
  for (const field of Object.values(t.getFields())) {
    const dirs = getDirectiveExtensions(field);
    const rrf = dirs?.resolveRootField?.[0]?.field;
    const jsonName =
      typeof rrf === 'string'
        ? rrf
        : (field.extensions as any)?.directives?.resolveRootField?.[0]?.field;
    const nested = buildInputBodySelection(field.type, depth + 1);
    const { named: leafNamed, listDepth: leafListDepth } = unwrapInputType(field.type);
    const enumLeaf =
      !nested && isEnumType(leafNamed) && getEnumNameToJsonRemap(leafNamed).length
        ? wrapBodyFieldExprWithEnumMatch(field.name, leafNamed, leafListDepth)
        : undefined;
    if (jsonName && jsonName !== field.name) {
      hasRemap = true;
      const lhs = /^[A-Za-z_][\w]*$/.test(jsonName) ? jsonName : JSON.stringify(jsonName);
      if (nested) {
        lines.push(wrapNullableObjectBodyField(lhs, field.name, nested, leafListDepth));
      } else if (enumLeaf) {
        lines.push(`${lhs}: ${enumLeaf}`);
      } else {
        lines.push(`${lhs}: ${field.name}`);
      }
    } else if (nested) {
      hasRemap = true;
      lines.push(wrapNullableObjectBodyField(field.name, field.name, nested, leafListDepth));
    } else if (enumLeaf) {
      hasRemap = true;
      lines.push(`${field.name}: ${enumLeaf}`);
    } else {
      lines.push(field.name);
    }
  }
  if (!hasRemap) return undefined;
  return lines.join('\n');
}

/**
 * When a root `@connect(selection: "$")` returns an enum or `[Enum]` whose JSON
 * values differ from GraphQL names, bake `$->match` / `$->map(@->match)` so Mesh
 * `@enum` can be stripped from the SDL.
 */
export function bakeEnumRootSelection(selection: string, returnType: GraphQLOutputType): string {
  if (selection !== '$') return selection;
  let t: GraphQLOutputType = returnType;
  let isList = false;
  while (isNonNullType(t)) t = t.ofType;
  if (isListType(t)) {
    isList = true;
    t = t.ofType;
    while (isNonNullType(t)) t = t.ofType;
  }
  if (!isEnumType(t)) return selection;
  const pairs = getEnumNameToJsonRemap(t);
  if (!pairs.length) return selection;
  // JSON value → GraphQL enum name (response direction).
  const arms = pairs
    .map(([gql, json]) => `[${JSON.stringify(json)}, ${JSON.stringify(gql)}]`)
    .join(', ');
  if (isList) {
    return `$->map(@->match(${arms}, [@, @]))`;
  }
  return `$->match(${arms}, [@, $])`;
}

/**
 * After the schema is built (links attached), expand plain oneOf `$` selections
 * to Connectors v0.4 abstract-type spreads when possible (#10198).
 *
 * Always try when the return type is a plain multi-member union (not only when
 * remapped enums exist): Router rejects bare `$` / flat merges on union returns.
 * Falls back to `$` when no exclusive-field discriminator can be derived.
 */
export function bakePlainUnionEnumSelection(
  selection: string,
  returnType: GraphQLOutputType,
  limit?: ResolvedConnectSelectionLimit,
): string {
  if (selection !== '$') return selection;
  const named = unwrapType(returnType);
  if (!isUnionType(named) || named.getTypes().length < 2) return selection;
  if (buildStatusUnionConnectExtras(named) || buildDiscriminatorTypenameSelection(named)) {
    return selection;
  }
  const limitResolved = limit ?? resolveConnectSelectionLimit();
  // Fresh visit budget per root field (shared limit objects must not accumulate
  // visits across unrelated fields when members start at depth > 0).
  limitResolved.passthroughVisits = 0;
  limitResolved.visitBudgetExhausted = false;

  const finishAbstract = (abstractSel: string): string => {
    if (!abstractSel) {
      return selection;
    }
    if (limitResolved.visitBudgetExhausted) {
      if (limitResolved.overLimit === 'passthrough') {
        warnConnectSelectionPassthrough(limitResolved, named.name);
      }
      // Partial abstract spread after the visit budget: keep `$` / caller fallback.
      return selection;
    }
    if (compactSelectionLength(abstractSel) > limitResolved.maxLength) {
      if (limitResolved.overLimit === 'passthrough') {
        warnConnectSelectionPassthrough(limitResolved, named.name);
        return selection;
      }
      // `leavesOnly`: shrink to scalar/enum leaves under the cap when possible.
      limitResolved.visitBudgetExhausted = false;
      limitResolved.passthroughVisits = 0;
      const leafSel = buildSelectionForType(named, {
        limit: limitResolved,
        expandPlainUnions: true,
        leavesOnly: true,
      });
      if (
        leafSel &&
        !limitResolved.visitBudgetExhausted &&
        compactSelectionLength(leafSel) <= limitResolved.maxLength
      ) {
        return leafSel;
      }
      return selection;
    }
    // Nullable JSON null wrapping (`$->match([null, null], [@, ...spread])`) is
    // rejected by Router's selection parser (nom::Eof). Leave null handling to
    // the gateway when the field is nullable; presence discriminators still apply
    // for object payloads.
    return abstractSel;
  };

  // Prefer abstract-type spread; expandPlainUnions also falls back to flat merge
  // when exclusive fields are missing (Hive-only path).
  if (!typeTreeHasRemappedEnum(named)) {
    return finishAbstract(
      buildPlainOneOfAbstractSelection(named, {
        limit: limitResolved,
      }),
    );
  }
  const expanded = buildSelectionForType(named, {
    limit: limitResolved,
    expandPlainUnions: true,
  });
  return finishAbstract(expanded);
}

/**
 * Object-body entries for remapped `$args.input` fields (used when
 * `requestBaseBody` was baked as `{ …base, ...$args.input }`).
 * Example: `"product-name": $args.input.product_name`.
 */
function buildRemappedInputObjectEntries(
  inputType: GraphQLInputType,
  inputPath = '$args.input',
  depth = 0,
): string[] | undefined {
  if (depth > 4) return undefined;
  let t: GraphQLInputType = inputType;
  while (isNonNullType(t) || isListType(t)) {
    t = t.ofType as GraphQLInputType;
  }
  if (!isInputObjectType(t)) return undefined;
  const lines: string[] = [];
  let hasRemap = false;
  for (const field of Object.values(t.getFields())) {
    const dirs = getDirectiveExtensions(field);
    const rrf = dirs?.resolveRootField?.[0]?.field;
    const jsonName =
      typeof rrf === 'string'
        ? rrf
        : (field.extensions as any)?.directives?.resolveRootField?.[0]?.field;
    const nested = buildInputBodySelection(field.type, depth + 1);
    const valuePath = `${inputPath}.${field.name}`;
    const { named: leafNamed, listDepth: leafListDepth } = unwrapInputType(field.type);
    const enumLeaf =
      !nested && isEnumType(leafNamed) && getEnumNameToJsonRemap(leafNamed).length
        ? wrapBodyFieldExprWithEnumMatch(valuePath, leafNamed, leafListDepth)
        : undefined;
    if (jsonName && jsonName !== field.name) {
      hasRemap = true;
      const lhs = /^[A-Za-z_][\w]*$/.test(jsonName) ? jsonName : JSON.stringify(jsonName);
      if (nested) {
        lines.push(wrapNullableObjectBodyField(lhs, valuePath, nested, leafListDepth));
      } else if (enumLeaf) {
        lines.push(`${lhs}: ${enumLeaf}`);
      } else {
        lines.push(`${lhs}: ${valuePath}`);
      }
    } else if (nested) {
      hasRemap = true;
      lines.push(wrapNullableObjectBodyField(field.name, valuePath, nested, leafListDepth));
    } else if (enumLeaf) {
      hasRemap = true;
      lines.push(`${field.name}: ${enumLeaf}`);
    } else {
      lines.push(`${field.name}: ${valuePath}`);
    }
  }
  if (!hasRemap) return undefined;
  return lines;
}

/**
 * Rewrite `$args.input` body to include baked `@resolveRootField` key remaps.
 * Also expands `...$args.input` inside requestBaseBody object selections so
 * remapped JSON names are not lost when a base body is present.
 */
export function bakeInputBodySelection(
  body: string | undefined,
  args: Record<string, { type: GraphQLInputType }> | ReadonlyArray<GraphQLArgument> | undefined,
): string | undefined {
  if (!body || !args) return body;
  const trimmed = body.trim();
  const argList = Array.isArray(args)
    ? args
    : Object.entries(args).map(([name, arg]) => ({ ...arg, name }));
  const inputArg = argList.find(a => a.name === 'input');
  if (!inputArg) return body;

  // `{ base… ...$args.input }` from inferBodySelection - expand remapped input fields.
  if (trimmed.includes('...$args.input')) {
    const entries = buildRemappedInputObjectEntries(inputArg.type);
    if (!entries?.length) return body;
    return trimmed.replace(/\.\.\.\$args\.input\b/, entries.join('\n  '));
  }

  if (trimmed !== '$args.input' && !trimmed.startsWith('$args.input {')) {
    return body;
  }
  // Already has an explicit subselection - leave it.
  if (trimmed.includes('{')) return body;
  const sub = buildInputBodySelection(inputArg.type);
  if (!sub) return body;
  const { listDepth } = unwrapInputType(inputArg.type);
  const objectLit = `{\n${indentNestedSelection(sub)}\n}`;
  // Top-level array bodies must map per element; a bare object projection against
  // the array collapses remapped lists to `{}`. Bind bare remaps via object-lit
  // match arms (same pattern as nested list fields).
  if (listDepth > 0) {
    let mapped = `@->match([null, null], [@, ${objectLit}])`;
    for (let i = 1; i < listDepth; i++) {
      mapped = `@->map(${mapped})`;
    }
    return `$args.input->map(${mapped})`;
  }
  // Bare `$args.input { … }` remaps enum/date leaves for Connect runtimes. Do not
  // wrap with `$args.input->match([null, null], [@, { … }])`: object-literal match
  // arms are not bound to the match left on every runtime, which can POST `{}`.
  // Whole-body null / omit presence for remapped input is deferred.
  return `$args.input ${objectLit}`;
}

/**
 * Loader `queryParams` option keys that operations already map to `$args.*` must
 * not also be stamped on `@source(http.queryParams)` as static literals.
 * Connect appends source then connect queryParams without deleting duplicates.
 * For an OpenAPI/JSON Schema query arg, the Mesh option means a GraphQL default
 * the field arg can override — not a second repeated key.
 * Interpolated option values (`{env.X}` / `$env.X`) stay on `@source`.
 */
export function queryParamsForSourceDirective(
  queryParams: Record<string, string | number | boolean> | undefined,
  operations: ReadonlyArray<{ queryParamArgMap?: Record<string, string> } | object>,
): Record<string, string | number | boolean> | undefined {
  if (!queryParams || !Object.keys(queryParams).length) {
    return undefined;
  }
  const argMapped = new Set<string>();
  for (const op of operations) {
    const map =
      op && typeof op === 'object' && 'queryParamArgMap' in op
        ? (op as { queryParamArgMap?: Record<string, string> }).queryParamArgMap
        : undefined;
    for (const key of Object.keys(map || {})) {
      argMapped.add(key);
    }
  }
  const filtered: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(queryParams)) {
    if (argMapped.has(key) && !(typeof value === 'string' && /[{$]/.test(value))) {
      continue;
    }
    filtered[key] = value;
  }
  return Object.keys(filtered).length ? filtered : undefined;
}

export function buildSourceDirectiveArgs(opts: {
  name: string;
  endpoint: string;
  headers?: Record<string, string> | [string, string][];
  queryParams?: Record<string, string | number | boolean>;
}): { name: string; http: Record<string, unknown> } {
  const http: Record<string, unknown> = {
    baseURL: toConnectPathTemplate(opts.endpoint),
  };
  const headers = headersToConnectMappings(opts.headers);
  if (headers) {
    http.headers = headers;
  }
  if (opts.queryParams && Object.keys(opts.queryParams).length) {
    http.queryParams = Object.entries(opts.queryParams)
      .map(([key, value]) => {
        const raw = String(value);
        // `{args.apiKey}` → `$args.apiKey`; constants use `$()` literals
        const normalized = /[{$]/.test(raw)
          ? toConnectPathTemplate(raw).replace(/^\{(.*)\}$/, '$1')
          : `$(${JSON.stringify(value)})`;
        return `${key}: ${normalized}`;
      })
      .join('\n');
  }
  return {
    name: opts.name,
    http,
  };
}
