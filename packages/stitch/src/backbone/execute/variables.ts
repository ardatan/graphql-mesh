import {
  getNamedType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  type GraphQLError as GraphQLErrorType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { getCoercedVariableValues } from '@graphql-tools/delegate';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { coerceLazyVariableValue, createLazyVariableValues } from '../lazyVariables.js';
import {
  compileVariableCoercers,
  type QueryPlanVariableCoercers,
} from '../plan/variableCoercers.js';
import { ensureVariableValue } from '../runIf.js';
import type { BackboneExecutionContext } from '../types.js';
import { nodeVariableValue } from './nodeVariableValue.js';
import { LOCAL_ROOT_LEAF_KEYS } from './symbols.js';

/**
 * Raw node value for one name. A flat wire map is read directly. When that map
 * is absent, GraphQL 17 sources are read on demand: only an own `value` that
 * is not undefined counts as client input.
 */
export function nodeWireValue(ctx: BackboneExecutionContext, name: string): unknown {
  const wire = ctx.wireVariableValues;
  if (wire != null) {
    // Own-key only: plain `{}` wire maps inherit Object names (`constructor`,
    // `toString`) that must not be treated as client input.
    if (!Object.prototype.hasOwnProperty.call(wire, name)) {
      return undefined;
    }
    return wire[name];
  }
  const sources = ctx.variableSources;
  if (sources == null) {
    return undefined;
  }
  const src = sources[name];
  if (src == null || typeof src !== 'object') {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(src, 'value')) {
    return undefined;
  }
  const value = (src as { value: unknown }).value;
  return value === undefined ? undefined : value;
}

/**
 * True when the client supplied this name (wire own-key, or GQL17 source with
 * own `value`). Checked on demand — no separate supplied-name Set iteration.
 * Plan defaults stay local so the subgraph can apply its AST default.
 */
export function shouldForwardRawNodeVariable(ctx: BackboneExecutionContext, name: string): boolean {
  const wire = ctx.wireVariableValues;
  if (wire != null) {
    return Object.prototype.hasOwnProperty.call(wire, name) && wire[name] !== undefined;
  }
  const sources = ctx.variableSources;
  if (sources == null) {
    return false;
  }
  const src = sources[name];
  if (src == null || typeof src !== 'object') {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(src, 'value')) {
    return false;
  }
  return (src as { value: unknown }).value !== undefined;
}

/** True when the named type (after non-null / list wrappers) is a leaf. */
export function isLeafOutputType(returnType: GraphQLOutputType): boolean {
  return isLeafType(getNamedType(returnType));
}

export function markLocalRootLeafKey(data: Record<string, any>, responseKey: string): void {
  let keys = data[LOCAL_ROOT_LEAF_KEYS as any] as Set<string> | undefined;
  if (!keys) {
    keys = new Set();
    Object.defineProperty(data, LOCAL_ROOT_LEAF_KEYS, {
      value: keys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  keys.add(responseKey);
}

export function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Map `_nullable_id` / `_nonNullable_id` response keys back to `id`.
 *
 * Preserves shared object identity: when the same plain object / array appears
 * at multiple response positions (subgraph returned one shared ref), the
 * unwrapped tree keeps one shared copy so contextual nodes can detect the
 * shared parent and fork. A fresh WeakMap is used per root call.
 *
 * When `type` is provided, leaf values (scalars / enums / JSON scalars) are
 * left untouched so payload keys like `message` / `extensions` are not
 * rewritten as if they were nullability aliases.
 */
function hasNullabilityAliasKey(value: any, seen: WeakSet<object>): boolean {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasNullabilityAliasKey(item, seen)) {
        return true;
      }
    }
    return false;
  }
  if (!isPlainObject(value)) {
    return false;
  }
  for (const key of Object.keys(value) as string[]) {
    if (key.startsWith('_nullable_') || key.startsWith('_nonNullable_')) {
      return true;
    }
    if (hasNullabilityAliasKey(value[key], seen)) {
      return true;
    }
  }
  return false;
}

export function unwrapNullabilityAliases(
  value: any,
  seen?: WeakMap<object, any>,
  type?: GraphQLOutputType | null,
): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  // Lean / federation payloads almost never use nullability aliases. Avoid a
  // full deep clone when the tree has no `_nullable_` / `_nonNullable_` keys.
  if (!hasNullabilityAliasKey(value, new WeakSet())) {
    return value;
  }
  const cache = seen ?? new WeakMap<object, any>();
  const cached = cache.get(value);
  if (cached !== undefined) {
    return cached;
  }

  let effectiveType = type ?? undefined;
  while (effectiveType && isNonNullType(effectiveType)) {
    effectiveType = effectiveType.ofType;
  }

  if (Array.isArray(value)) {
    const itemType = effectiveType && isListType(effectiveType) ? effectiveType.ofType : undefined;
    const out: any[] = [];
    // Register before recursing so cycles / shared tails reuse this array.
    cache.set(value, out);
    for (const item of value) {
      out.push(unwrapNullabilityAliases(item, cache, itemType));
    }
    return out;
  }
  // Date/Buffer/ObjectId: Object.entries is empty → would become `{}`.
  if (!isPlainObject(value)) {
    return value;
  }
  // Leaf (incl. custom / JSON scalars): keep wire keys as-is.
  if (effectiveType && isLeafType(getNamedType(effectiveType))) {
    return value;
  }

  const named = effectiveType ? getNamedType(effectiveType) : undefined;
  const objectFields =
    named && (isObjectType(named) || isInterfaceType(named)) ? named.getFields() : undefined;

  const out: Record<string, any> = {};
  cache.set(value, out);
  for (const [key, v] of Object.entries(value)) {
    const unwrapped = key.startsWith('_nullable_')
      ? key.slice('_nullable_'.length)
      : key.startsWith('_nonNullable_')
        ? key.slice('_nonNullable_'.length)
        : key;
    const fieldType = objectFields?.[unwrapped]?.type;
    out[unwrapped] = unwrapNullabilityAliases(v, cache, fieldType);
  }
  return out;
}

export function ensureUsedVariableValues(
  names: Iterable<string> | null | undefined,
  variableValues: Record<string, any>,
  variableCoercers?: QueryPlanVariableCoercers,
): void {
  if (names == null) {
    return;
  }
  if (Array.isArray(names) && names.length === 0) {
    return;
  }
  for (const name of names) {
    ensureVariableValue(variableValues, name, variableCoercers);
  }
}

/** True when wire has a defined own key that the coerced bag does not. */
export function wireHasNamesMissingFromCoerced(
  wire: Record<string, any>,
  coerced: Record<string, any>,
  names: Iterable<string>,
): boolean {
  for (const name of names) {
    if (!Object.prototype.hasOwnProperty.call(wire, name) || wire[name] === undefined) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(coerced, name) || coerced[name] === undefined) {
      return true;
    }
  }
  return false;
}

/** Allocate a collision-free merge-arg variable name (master uses `_stitch_*`). */
export function mergeVariableName(
  argName: string,
  reservedVariableNames?: ReadonlySet<string>,
): string {
  if (!reservedVariableNames?.has(argName)) {
    return argName;
  }
  let i = 0;
  let candidate: string;
  do {
    candidate = i === 0 ? `_stitch_${argName}` : `_stitch_${argName}_${i}`;
    i++;
  } while (reservedVariableNames.has(candidate));
  return candidate;
}

/** Remap `argsFromKeys` output keys onto {@link mergeVariableName}. */
export function remapMergeArgsToVariables(
  args: Record<string, any>,
  reservedVariableNames?: ReadonlySet<string>,
): Record<string, any> {
  const out: Record<string, any> = Object.create(null);
  for (const [name, value] of Object.entries(args)) {
    out[mergeVariableName(name, reservedVariableNames)] = value;
  }
  return out;
}

/**
 * Bind plan-stamped client variable names for a hop. No document AST walk —
 * names come from the QueryPlan (Island.variableNames, etc.).
 */
export function pickClientVariables(
  names: readonly string[] | null | undefined,
  ctx: BackboneExecutionContext,
): Record<string, unknown> | undefined {
  if (names == null || names.length === 0) {
    return undefined;
  }
  const out: Record<string, unknown> = Object.create(null);
  let wrote = false;
  for (const name of names) {
    // Same raw-node rules: only forward client-supplied names; prefer wire
    // form (enum names / JSON) over coerced internals, with coerced fallback
    // for non-plain runtime objects (Upload-like); keep explicit nulls.
    // Wire may use hop-remapped names (`$input`) while the upstream coerced
    // bag still has the client names (`$deviceInput`) — still forward wire.
    if (!shouldForwardRawNodeVariable(ctx, name)) {
      continue;
    }
    const wireVal = nodeWireValue(ctx, name);
    const hasCoerced =
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined;
    const value = nodeVariableValue(wireVal, hasCoerced ? ctx.variableValues[name] : undefined);
    if (value !== undefined) {
      out[name] = value;
      wrote = true;
    }
  }
  return wrote ? out : undefined;
}

/**
 * GQL16 has no `sources[].value`. Serialize coerced runtime values back to
 * wire/input form via plan-compiled per-variable {@link CompiledVariableCoercer.toWire}.
 * Execute does not re-walk input type kinds.
 */
export function wireValuesFromCoerced(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  coerced: Record<string, any>,
  variableCoercers?: QueryPlanVariableCoercers,
): Record<string, any> {
  const names = Object.keys(coerced);
  if (names.length === 0) {
    return Object.create(null);
  }
  const coercers = variableCoercers ?? compileVariableCoercers(schema, operation);
  const wire: Record<string, any> = Object.create(null);
  for (const name of names) {
    const coercer = coercers?.get(name);
    wire[name] = coercer != null ? coercer.toWire(coerced[name]) : coerced[name];
  }
  return wire;
}

/**
 * Dual wire/coerced bags for execute and projection.
 *
 * - `info.variableValues` present: already coerced upstream. Do not coerce again.
 *   Wire is `request.variables` when the proxy passed Yoga's uncoerced map.
 *   Otherwise GraphQL 17 hops read `sources[].value` on demand. GraphQL 16
 *   serialize-back still builds the wire map once.
 * - `info.variableValues` missing: `request.variables` is the raw client map.
 *   Each variable is coerced once, on first read, and the result is cached.
 *
 * - `wire`: client/source values for raw subgraph nodes (enum names, JSON)
 * - `coerced`: runtime values for Island / local `getArgumentValues`, and for
 *   Upload-like non-plain wire fallbacks on raw nodes
 */
export function buildDualVariableBags(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  request: ExecutionRequest,
  variableCoercers?: QueryPlanVariableCoercers,
):
  | {
      ok: true;
      wire: Record<string, any> | undefined;
      coerced: Record<string, any>;
      sources?: Record<string, unknown>;
    }
  | { ok: false; errors: GraphQLErrorType[] } {
  // No client variable definitions: skip coerce / serialize-back / lazy proxy.
  // Hop-generated variables (merge keys, context args, resolveTo binds) still
  // build their own maps at the hop — they do not use this dual bag.
  const varDefs = operation.variableDefinitions;
  if (varDefs == null || varDefs.length === 0) {
    return { ok: true, wire: undefined, coerced: Object.create(null) };
  }

  const infoValues = request.info?.variableValues;
  if (infoValues != null) {
    const coercedMap = getCoercedVariableValues(infoValues);
    // Mutable bag: ensureVariableValue may fill defaults onto it. Do not share
    // frozen EMPTY_OBJECT.
    const coerced =
      coercedMap != null ? { ...coercedMap } : (Object.create(null) as Record<string, any>);
    // Genuine GraphQL 17 wrapper: getCoercedVariableValues returns the inner
    // coerced map, not the info object itself. Keep sources for subscription
    // and publish even when the wire bag is request.variables.
    // Compare through unknown: getCoercedVariableValues returns a plain map,
    // while GraphQL 17 info.variableValues is a VariableValues wrapper.
    const sources =
      coercedMap != null &&
      (coercedMap as unknown) !== (infoValues as unknown) &&
      typeof infoValues === 'object'
        ? (infoValues as { sources?: Record<string, unknown> }).sources
        : undefined;
    // Proxying resolvers forward Yoga's uncoerced map as request.variables.
    // info.variableValues means upstream already coerced - do not coerce again
    // when the maps share names. If wire has client-supplied names the coerced
    // bag lacks (empty upstream bag, or hop remap), use the plan-compiled lazy
    // bag over wire so ensure / subscription share one coerce path.
    if (request.variables != null) {
      const wire = request.variables;
      const coercers = variableCoercers ?? compileVariableCoercers(schema, operation);
      if (coercers != null && wireHasNamesMissingFromCoerced(wire, coerced, coercers.keys())) {
        return {
          ok: true,
          wire,
          coerced: createLazyVariableValues(coercers, wire),
          sources,
        };
      }
      return { ok: true, wire, coerced, sources };
    }
    if (sources != null && typeof sources === 'object' && !Array.isArray(sources)) {
      return { ok: true, wire: undefined, coerced, sources };
    }
    const coercers = variableCoercers ?? compileVariableCoercers(schema, operation);
    return {
      ok: true,
      wire: wireValuesFromCoerced(schema, operation, coerced, coercers),
      coerced,
    };
  }

  const wire = request.variables;

  // Plain executor: keep the raw map. Each variable coerces once on first read
  // through the plan-compiled coercer (or a one-shot compile if the plan has none).
  const coercers = variableCoercers ?? compileVariableCoercers(schema, operation);
  if (coercers == null) {
    return {
      ok: true,
      wire,
      coerced: wire != null ? { ...wire } : Object.create(null),
    };
  }
  return { ok: true, wire, coerced: createLazyVariableValues(coercers, wire) };
}
