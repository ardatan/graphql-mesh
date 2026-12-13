import {
  astFromValue,
  getVariableValues as coerceVariableValues,
  getNamedType,
  getNullableType,
  GraphQLError,
  isInputObjectType,
  isInputType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  typeFromAST,
  valueFromAST,
  valueFromASTUntyped,
  visit,
  type DocumentNode,
  type GraphQLError as GraphQLErrorType,
  type GraphQLInputType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';
import { createDefaultExecutor, getCoercedVariableValues } from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import type { ExecutionRequest, Executor } from '@graphql-tools/utils';
import { ensureVariableValue } from '../runIf.js';
import type { BackboneExecutionContext } from '../types.js';
import { nodeVariableValue } from './nodeVariableValue.js';
import { LOCAL_ROOT_LEAF_KEYS } from './symbols.js';

export const EMPTY_SUPPLIED_VARIABLE_NAMES: ReadonlySet<string> = new Set();

/**
 * Whether a node variable should be forwarded on a raw subgraph request.
 * Typed plan defaults stay in `variableValues` for local evaluation; omit
 * originally absent names when the prepared document carries the default so
 * the subgraph sees the AST default (e.g. enum name) rather than a coerced
 * internal value.
 */
/**
 * Raw node value for one name. A flat wire map is read directly. When that map
 * is absent, GraphQL 17 sources are read on demand: only an own `value` that
 * is not undefined counts as client input.
 */
export function nodeWireValue(ctx: BackboneExecutionContext, name: string): unknown {
  const wire = ctx.wireVariableValues;
  if (wire != null) {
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

export function shouldForwardRawNodeVariable(ctx: BackboneExecutionContext, name: string): boolean {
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
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    // Same raw-node rules: only forward client-supplied names; prefer wire
    // form (enum names / JSON) over coerced internals, with coerced fallback
    // for non-plain runtime objects (Upload-like); keep explicit nulls.
    if (!shouldForwardRawNodeVariable(ctx, name)) {
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      out[name] = nodeVariableValue(nodeWireValue(ctx, name), ctx.variableValues[name]);
    }
  }
  return out;
}

/**
 * GQL16 has no `sources[].value`. Serialize coerced runtime values back to
 * wire/input form (enum names, etc.) for raw subgraph hops.
 *
 * Walks lists / input objects per field so a failed asymmetric-scalar
 * round-trip does not fall back the whole variable. Leaf rule: use
 * serialize-back when `parseValue` accepts it; otherwise keep the coerced
 * runtime value for that leaf only.
 */
function wireValueFromCoerced(type: GraphQLInputType, coerced: unknown): unknown {
  if (coerced == null) {
    return coerced;
  }
  const nullable = getNullableType(type);
  if (isListType(nullable)) {
    if (!Array.isArray(coerced)) {
      return coerced;
    }
    return coerced.map(item => wireValueFromCoerced(nullable.ofType, item));
  }
  if (isInputObjectType(nullable)) {
    if (typeof coerced !== 'object') {
      return coerced;
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const [fieldName, field] of Object.entries(nullable.getFields())) {
      if (!Object.prototype.hasOwnProperty.call(coerced, fieldName)) {
        continue;
      }
      out[fieldName] = wireValueFromCoerced(
        field.type,
        (coerced as Record<string, unknown>)[fieldName],
      );
    }
    return out;
  }
  try {
    const ast = astFromValue(coerced, type);
    if (ast == null) {
      return coerced;
    }
    const serialized = valueFromASTUntyped(ast);
    if (isLeafType(nullable)) {
      try {
        nullable.parseValue(serialized);
        return serialized;
      } catch {
        return coerced;
      }
    }
    return serialized;
  } catch {
    return coerced;
  }
}

/** @internal Exported for dual-bag / GQL16 asymmetric scalar regressions. */
export function wireValuesFromCoerced(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  coerced: Record<string, any>,
): Record<string, any> {
  const wire: Record<string, any> = Object.create(null);
  for (const def of operation.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    if (!Object.prototype.hasOwnProperty.call(coerced, name)) {
      continue;
    }
    const type = typeFromAST(schema, def.type);
    if (type == null || !isInputType(type)) {
      wire[name] = coerced[name];
      continue;
    }
    wire[name] = wireValueFromCoerced(type, coerced[name]);
  }
  return wire;
}

/**
 * Dual wire/coerced bags for execute and projection.
 *
 * - `info.variableValues` present: already coerced upstream. Do not coerce again.
 *   Wire comes from `context.params.variables` when that map exists. Otherwise
 *   GraphQL 17 hops read `sources[].value` on demand. GraphQL 16 serialize-back
 *   still builds the wire map once.
 * - `info.variableValues` missing: `request.variables` is the raw client map.
 *   Coerce once. Coercion failure is a request error for the caller.
 *
 * - `wire`: client/source values for raw subgraph nodes (enum names, JSON)
 * - `coerced`: runtime values for Island / local `getArgumentValues`, and for
 *   Upload-like non-plain wire fallbacks on raw nodes
 */
export function buildDualVariableBags(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  request: ExecutionRequest,
):
  | {
      ok: true;
      wire: Record<string, any> | undefined;
      coerced: Record<string, any>;
      sources?: Record<string, unknown>;
    }
  | { ok: false; errors: GraphQLErrorType[] } {
  const infoValues = request.info?.variableValues;
  if (infoValues != null) {
    const coercedMap = getCoercedVariableValues(infoValues) ?? {};
    const coerced = { ...coercedMap };
    // Genuine GraphQL 17 wrapper: getCoercedVariableValues returns the inner
    // coerced map, not the info object itself. Keep sources for subscription
    // and publish even when the wire bag comes from params.
    const sources =
      coercedMap !== infoValues && infoValues != null && typeof infoValues === 'object'
        ? (infoValues as { sources?: Record<string, unknown> }).sources
        : undefined;
    const params = (
      request.context as { params?: { variables?: Record<string, any> | null } } | undefined
    )?.params?.variables;
    if (params != null) {
      return { ok: true, wire: params, coerced, sources };
    }
    if (sources != null && typeof sources === 'object' && !Array.isArray(sources)) {
      return { ok: true, wire: undefined, coerced, sources };
    }
    return {
      ok: true,
      wire: wireValuesFromCoerced(schema, operation, coerced),
      coerced,
    };
  }

  const wire = request.variables;
  const varDefs = operation.variableDefinitions ?? [];
  if (!varDefs.length) {
    return { ok: true, wire, coerced: wire != null ? { ...wire } : {} };
  }

  // GraphQL coercion reads the input map with hasOwn. Check a missing map
  // before that call. Wire stays undefined when the client sent no variables.
  if (wire == null) {
    const coerced: Record<string, any> = {};
    const errors: GraphQLErrorType[] = [];
    for (const def of varDefs) {
      const name = def.variable.name.value;
      if (def.defaultValue != null) {
        const type = typeFromAST(schema, def.type);
        if (type != null && isInputType(type)) {
          try {
            coerced[name] = valueFromAST(def.defaultValue, type);
          } catch (error) {
            errors.push(
              error instanceof GraphQLError
                ? error
                : new GraphQLError(`Variable "$${name}" has invalid default value.`),
            );
          }
        }
        continue;
      }
      const type = typeFromAST(schema, def.type);
      if (type != null && isNonNullType(type)) {
        errors.push(
          new GraphQLError(
            `Variable "$${name}" of required type "${String(type)}" was not provided.`,
            {
              nodes: def,
            },
          ),
        );
      }
    }
    if (errors.length) {
      return { ok: false, errors };
    }
    return { ok: true, wire, coerced };
  }

  const coercedResult = coerceVariableValues(schema, varDefs, wire, { maxErrors: 50 });
  const normalized = coerceGetVariableValuesResult(coercedResult);
  if ('errors' in normalized) {
    return { ok: false, errors: [...normalized.errors] };
  }
  const coerced = { ...normalized.variableValues.coerced };
  return { ok: true, wire, coerced, sources: normalized.variableValues.sources };
}

/**
 * Rewrite a delegated subgraph request so the subgraph executor receives raw
 * wire values. Client names follow the raw-node rules. Generated variables are
 * serialized back when the gateway schema can name them, then the Upload
 * fallback still applies.
 */
export function rewriteSubgraphVariables(
  document: DocumentNode,
  variables: Record<string, any> | undefined,
  ctx: BackboneExecutionContext,
): Record<string, any> | undefined {
  if (variables == null) {
    return variables;
  }
  const op = document.definitions.find(def => def.kind === Kind.OPERATION_DEFINITION);
  if (op == null || op.kind !== Kind.OPERATION_DEFINITION) {
    return variables;
  }
  const clientNames = new Set(
    (ctx.operation.variableDefinitions ?? []).map(def => def.variable.name.value),
  );
  const out: Record<string, any> = { ...variables };
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    if (clientNames.has(name)) {
      if (!shouldForwardRawNodeVariable(ctx, name)) {
        if (def.defaultValue != null) {
          delete out[name];
        }
        continue;
      }
      if (
        Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
        ctx.variableValues[name] !== undefined
      ) {
        out[name] = nodeVariableValue(nodeWireValue(ctx, name), ctx.variableValues[name]);
      }
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(out, name) || out[name] === undefined) {
      continue;
    }
    const type = typeFromAST(ctx.schema, def.type);
    const serialized =
      type != null && isInputType(type) ? wireValueFromCoerced(type, out[name]) : out[name];
    out[name] = nodeVariableValue(serialized, out[name]);
  }
  return out;
}

/**
 * Subschema config whose executor rewrites variables before the real subgraph
 * executor runs. A plain config avoids Subschema private fields and keeps
 * merge resolver identity on the original subschema.
 */
export function subschemaWithWireVariables(
  subschema: Subschema,
  ctx: BackboneExecutionContext,
): Subschema {
  const transformedSchema = subschema.transformedSchema ?? subschema.schema;
  // Match delegateToSchema: the subgraph executor runs against the original
  // schema after transforms rewrite the request. The transformed schema can
  // share field objects with the gateway, whose root resolvers are proxies.
  const base: Executor = subschema.executor ?? createDefaultExecutor(subschema.schema);
  // `transformedSchema` makes isSubschema true, so delegate uses the already
  // transformed schema and does not apply transforms a second time.
  // `schema` stays the original so delegation context matches a real Subschema.
  return {
    name: subschema.name,
    schema: subschema.schema,
    transformedSchema,
    executor(request: ExecutionRequest) {
      return base({
        ...request,
        variables: rewriteSubgraphVariables(request.document, request.variables, ctx),
      });
    },
    batch: subschema.batch,
    batchingOptions: subschema.batchingOptions,
    defer: subschema.defer,
    rootValue: subschema.rootValue,
    transforms: subschema.transforms,
    merge: subschema.merge,
  } as unknown as Subschema;
}
