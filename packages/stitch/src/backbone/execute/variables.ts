import {
  getVariableValues as coerceVariableValues,
  getNamedType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  visit,
  type DocumentNode,
  type GraphQLError,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { ensureVariableValue } from '../runIf.js';
import type { BackboneExecutionContext } from '../types.js';
import { hopVariableValue } from './hopVariableValue.js';
import { LOCAL_ROOT_LEAF_KEYS, WIRE_VARIABLE_VALUES } from './symbols.js';

export const EMPTY_SUPPLIED_VARIABLE_NAMES: ReadonlySet<string> = new Set();

/**
 * Whether a hop variable should be forwarded on a raw subgraph request.
 * Typed plan defaults stay in `variableValues` for local evaluation; omit
 * originally absent names when the prepared document carries the default so
 * the subgraph sees the AST default (e.g. enum name) rather than a coerced
 * internal value.
 */
export function shouldForwardRawHopVariable(ctx: BackboneExecutionContext, name: string): boolean {
  if ((ctx.suppliedVariableNames ?? EMPTY_SUPPLIED_VARIABLE_NAMES).has(name)) {
    return true;
  }
  return !(
    ctx.variableDefaults != null && Object.prototype.hasOwnProperty.call(ctx.variableDefaults, name)
  );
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

/** Drop @skip/@include - already evaluated at plan time. */

export function collectUsedVariableNames(node: SelectionNode): Set<string> {
  const used = new Set<string>();
  visit(node, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  return used;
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
 * unwrapped tree keeps one shared copy so contextual hops can detect the
 * shared parent and fork. A fresh WeakMap is used per root call.
 *
 * When `type` is provided, leaf values (scalars / enums / JSON scalars) are
 * left untouched so payload keys like `message` / `extensions` are not
 * rewritten as if they were nullability aliases.
 */
export function unwrapNullabilityAliases(
  value: any,
  seen?: WeakMap<object, any>,
  type?: GraphQLOutputType | null,
): any {
  if (value == null || typeof value !== 'object') {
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
  names: Iterable<string>,
  variableValues: Record<string, any>,
  variableDefaults?: Record<string, any>,
): void {
  for (const name of names) {
    ensureVariableValue(variableValues, name, variableDefaults);
  }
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

export function filterVariableDefinitions(
  defs: readonly VariableDefinitionNode[] | undefined,
  used: Set<string>,
): VariableDefinitionNode[] | undefined {
  if (!defs?.length) {
    return undefined;
  }
  const filtered = defs.filter(d => used.has(d.variable.name.value));
  return filtered.length ? filtered : undefined;
}

/**
 * When sibling inline fragments select the same field with conflicting
 * nullability (User.id: ID! vs Admin.id: ID), rewrite with `_nullable_` /
 * `_nonNullable_` aliases - same as finalizeGatewayRequest.
 */

export function addClientVariableDefinitions(
  document: DocumentNode,
  selectionSet: SelectionSetNode,
  ctx: BackboneExecutionContext,
): DocumentNode {
  const used = new Set<string>();
  visit(
    { kind: Kind.FIELD, name: { kind: Kind.NAME, value: '_' }, selectionSet },
    {
      Variable(v) {
        used.add(v.name.value);
      },
    },
  );
  const clientDefs = filterVariableDefinitions(ctx.operation.variableDefinitions, used);
  if (!clientDefs?.length) {
    return document;
  }
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  const existing = new Set((op.variableDefinitions ?? []).map(v => v.variable.name.value));
  const extra = clientDefs.filter(d => !existing.has(d.variable.name.value));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(def => {
      if (def.kind !== Kind.OPERATION_DEFINITION) {
        return def;
      }
      return {
        ...def,
        variableDefinitions: [...(def.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}

export function pickClientVariables(
  document: DocumentNode,
  ctx: BackboneExecutionContext,
): Record<string, unknown> {
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  const out: Record<string, unknown> = {};
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return out;
  }
  const wire = ctx.wireVariableValues;
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    // Same raw-hop rules: only forward client-supplied names; prefer wire
    // form (enum names / JSON) over coerced internals, with coerced fallback
    // for non-plain runtime objects (Upload-like); keep explicit nulls.
    if (!shouldForwardRawHopVariable(ctx, name)) {
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      out[name] = hopVariableValue(
        wire != null && Object.prototype.hasOwnProperty.call(wire, name) ? wire[name] : undefined,
        ctx.variableValues[name],
      );
    }
  }
  return out;
}

/**
 * Dual wire/coerced bags for execute and projection. Request identity is
 * unchanged - callers pass `request` through and read bags from the result.
 *
 * - `wire`: client/source values for raw subgraph hops (enum names, JSON)
 * - `coerced`: runtime values for Island / local `getArgumentValues`, and for
 *   Upload-like non-plain wire fallbacks on raw hops
 */
export function buildDualVariableBags(
  schema: GraphQLSchema,
  operation: { variableDefinitions?: readonly VariableDefinitionNode[] | null },
  request: ExecutionRequest,
):
  | {
      ok: true;
      wire: Record<string, any>;
      coerced: Record<string, any>;
      sources?: Record<string, unknown>;
    }
  | { ok: false; errors: GraphQLError[] } {
  const requestVariables: Record<string, any> = { ...(request.variables ?? {}) };
  const wireAttached = (request as any)[WIRE_VARIABLE_VALUES] as Record<string, any> | undefined;

  // Root-proxy attaches explicit wire and leaves `request.variables` as the
  // graphql-js coerced bag. Keep that coerced map — re-coercing from
  // serialize-back wire breaks GQL16 asymmetric custom scalars (serialize
  // output is not always a valid parseValue input).
  if (wireAttached != null) {
    return {
      ok: true,
      wire: { ...wireAttached },
      coerced: requestVariables,
    };
  }

  // Direct executor: `request.variables` is client/wire JSON — coerce once for
  // Island / local getArgumentValues; hops still use the wire copy.
  const wire: Record<string, any> = { ...requestVariables };
  const varDefs = operation.variableDefinitions ?? [];
  if (!varDefs.length) {
    return { ok: true, wire, coerced: { ...requestVariables } };
  }

  const coercedResult = coerceVariableValues(schema, varDefs, wire, { maxErrors: 50 });
  const normalized = coerceGetVariableValuesResult(coercedResult);
  if ('errors' in normalized) {
    return { ok: false, errors: [...normalized.errors] };
  }
  const coerced = { ...normalized.variableValues.coerced };
  return { ok: true, wire, coerced, sources: normalized.variableValues.sources };
}
