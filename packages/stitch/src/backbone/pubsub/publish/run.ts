import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isListType,
  isObjectType,
  isTypeSubTypeOf,
  Kind,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLError,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import type { ClientResponseKeys } from '../../clientResponseKeys.js';
import { evaluateRunIf } from '../../runIf.js';
import type { BackboneExecutionContext, QueryPlan, QueryPlanPublish } from '../../types.js';
import { stripInjectedPubSubKeys } from '../strip/injectedKeys.js';
import { isInjectedKey } from '../strip/shared.js';
import { getStitchPublishResult } from './plan.js';

type PendingStitchPublish = {
  publish: QueryPlanPublish;
  rawData: Record<string, unknown>;
  schema: GraphQLSchema;
  requestDocument: DocumentNode;
  operationName?: string | null;
  variableValues: Record<string, unknown>;
  rootValue?: unknown;
};

/** Publish after client projection so rejected scalars never reach the broker. */
const pendingStitchPublishByEpoch = new WeakMap<object, PendingStitchPublish>();
/** Context -> epoch for the execution that staged the pending publish. */
const stitchPublishEpochByContext = new WeakMap<object, object>();

/** Opaque copies stay memoized. Typed copies stay only while they are being built. */
type CopyState = {
  typed: WeakMap<object, unknown>;
  opaque: WeakMap<object, unknown>;
};

function createCopyState(): CopyState {
  return { typed: new WeakMap(), opaque: new WeakMap() };
}

/** Deep copy that does not rename keys. Used for scalars and for values with no field type. */
function cloneOpaque(value: unknown, state: CopyState): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const cached = state.opaque.get(value) ?? state.typed.get(value);
  if (cached !== undefined) {
    return cached;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    state.opaque.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneOpaque(value[i], state);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = Object.create(null);
  state.opaque.set(value, out);
  for (const key of Object.keys(record)) {
    Object.defineProperty(out, key, {
      value: cloneOpaque(record[key], state),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}

/** True when a fragment condition can apply to this object type. */
function fragmentConditionApplies(
  schema: GraphQLSchema,
  named: GraphQLNamedType,
  condition: string | undefined,
): boolean {
  if (condition == null || condition === named.name) {
    return true;
  }
  const conditionType = schema.getType(condition);
  if (conditionType == null) {
    return false;
  }
  return (
    isTypeSubTypeOf(schema, named, conditionType) || isTypeSubTypeOf(schema, conditionType, named)
  );
}

type CollectedField = {
  node: FieldNode;
  children: SelectionNode[] | null;
};

/** Later selections of the same response name append child fields to one array. */
function collectFieldSelection(
  existing: CollectedField | undefined,
  next: FieldNode,
): CollectedField {
  if (existing == null) {
    return { node: next, children: null };
  }
  if (next.selectionSet == null) {
    return existing;
  }
  if (existing.node.selectionSet == null && existing.children == null) {
    return { node: next, children: null };
  }
  if (existing.children == null) {
    existing.children = [...(existing.node.selectionSet?.selections ?? [])];
  }
  existing.children.push(...next.selectionSet.selections);
  return existing;
}

function selectionFields(
  schema: GraphQLSchema,
  parentType: GraphQLOutputType,
  selectionSet: SelectionSetNode | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
): Map<string, FieldNode> {
  const fields = new Map<string, FieldNode>();
  const named = getNamedType(parentType);
  if (!isCompositeType(named) || selectionSet == null) {
    return fields;
  }
  const collected = new Map<string, CollectedField>();
  const visited = new Set<string>();
  const walk = (current: SelectionSetNode): void => {
    for (const selection of current.selections) {
      if (selection.kind === Kind.FIELD) {
        const responseKey = selection.alias?.value ?? selection.name.value;
        collected.set(responseKey, collectFieldSelection(collected.get(responseKey), selection));
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (fragmentConditionApplies(schema, named, selection.typeCondition?.name.value)) {
          walk(selection.selectionSet);
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        if (visited.has(name)) {
          continue;
        }
        visited.add(name);
        const fragment = fragments[name];
        if (
          fragment != null &&
          fragmentConditionApplies(schema, named, fragment.typeCondition.name.value)
        ) {
          walk(fragment.selectionSet);
        }
      }
    }
  };
  walk(selectionSet);
  for (const [responseKey, entry] of collected) {
    if (entry.children == null) {
      fields.set(responseKey, entry.node);
      continue;
    }
    fields.set(responseKey, {
      ...entry.node,
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: entry.children,
      },
    });
  }
  return fields;
}

/**
 * Plain copy of the raw result, with the response names the client used.
 * Keys inside a scalar are left as they are: they are not response names.
 */
export function clonePlainPublishData(
  value: unknown,
  type: GraphQLOutputType,
  selectionSet: SelectionSetNode | undefined,
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  clientResponseKeys: ClientResponseKeys | undefined,
  state: CopyState = createCopyState(),
): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  // No client field was renamed, so the copy does not need the selection.
  if (clientResponseKeys == null) {
    return cloneOpaque(value, state);
  }
  const nullable = getNullableType(type);
  if (isListType(nullable)) {
    if (!Array.isArray(value)) {
      return cloneOpaque(value, state);
    }
    const cached = state.typed.get(value);
    if (cached !== undefined) {
      return cached;
    }
    const out: unknown[] = new Array(value.length);
    state.typed.set(value, out);
    try {
      for (let i = 0; i < value.length; i++) {
        out[i] = clonePlainPublishData(
          value[i],
          nullable.ofType,
          selectionSet,
          schema,
          fragments,
          clientResponseKeys,
          state,
        );
      }
      return out;
    } finally {
      state.typed.delete(value);
    }
  }
  const named = getNamedType(type);
  if (!isCompositeType(named)) {
    return cloneOpaque(value, state);
  }
  // A finished copy is not reused: the next selection may need different names.
  const cached = state.typed.get(value);
  if (cached !== undefined) {
    return cached;
  }
  if (Array.isArray(value)) {
    return cloneOpaque(value, state);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const objectType = isObjectType(named)
    ? named
    : typeof record.__typename === 'string'
      ? schema.getType(record.__typename)
      : undefined;
  const fields = selectionFields(
    schema,
    objectType != null && isObjectType(objectType) ? objectType : type,
    selectionSet,
    fragments,
  );
  const out: Record<string, unknown> = Object.create(null);
  state.typed.set(value, out);
  const write = (clientKey: string, next: unknown) =>
    Object.defineProperty(out, clientKey, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  const renamed: string[] = [];
  const child = (key: string): unknown => {
    const fieldNode = fields.get(key);
    const field =
      fieldNode != null && objectType != null && isObjectType(objectType)
        ? objectType.getFields()[fieldNode.name.value]
        : undefined;
    if (field == null || fieldNode == null) {
      return cloneOpaque(record[key], state);
    }
    return clonePlainPublishData(
      record[key],
      field.type,
      fieldNode.selectionSet,
      schema,
      fragments,
      clientResponseKeys,
      state,
    );
  };
  try {
    for (const key of Object.keys(record)) {
      if (clientResponseKeys?.has(key)) {
        // A shared record can carry an alias that belongs to another selection.
        if (fields.has(key)) {
          renamed.push(key);
        }
      } else {
        write(key, child(key));
      }
    }
    // After the plain keys: a client field wins over the key Stitching added.
    for (const key of renamed) {
      write(clientResponseKeys!.get(key)!, child(key));
    }
    return out;
  } finally {
    state.typed.delete(value);
  }
}

function filterInjectAliasErrors(
  errors: Error[],
  keyAliasPrefix: string,
  typenameAlias: string,
): Error[] {
  return errors.filter(error => {
    const path = (error as GraphQLError).path;
    if (!path?.length) {
      return true;
    }
    return !path.some(
      seg => typeof seg === 'string' && isInjectedKey(seg, keyAliasPrefix, typenameAlias),
    );
  });
}

/**
 * True when finalizeRootResult would set `data: null` for a failed non-null
 * mutation root. Publish must not fire in that case (matches pre-plan behavior
 * where Fusion saw the finalized null result and skipped publication).
 */
export function mutationRootWouldNullWhole(ctx: BackboneExecutionContext): boolean {
  if (ctx.operation.operation !== 'mutation') {
    return false;
  }
  const stamped = ctx.publishRootFields;
  if (stamped != null) {
    for (const field of stamped) {
      if (!evaluateRunIf(field.gate, ctx.variableValues, ctx.variableCoercers)) {
        continue;
      }
      const hasFieldError = ctx.errors.some(e => {
        const path = (e as GraphQLError).path;
        return !path?.length || path[0] === field.responseKey;
      });
      const missing = !(field.responseKey in ctx.data) || ctx.data[field.responseKey] === undefined;
      if (missing && hasFieldError && !field.nullable) {
        return true;
      }
      if (ctx.data[field.responseKey] === null && !field.nullable) {
        return true;
      }
    }
    return false;
  }
  return false;
}

/** Client document, with the response names `ctx.data` uses. */
function executedDocument(ctx: BackboneExecutionContext, request: ExecutionRequest): DocumentNode {
  if (ctx.clientResponseKeys == null) {
    return request.document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: [ctx.operation, ...Object.values(ctx.fragments)],
  };
}

function stripAndFilterInjectErrors(
  plan: QueryPlan,
  ctx: BackboneExecutionContext,
  request: ExecutionRequest,
): void {
  const publish = plan.publish;
  if (!publish?.didInjectKeys) {
    return;
  }
  ctx.data = stripInjectedPubSubKeys(ctx.data, {
    didInject: true,
    keyAliasPrefix: publish.keyAliasPrefix,
    typenameAlias: publish.typenameAlias,
    schema: ctx.schema,
    document: executedDocument(ctx, request),
    operationName: request.operationName,
  }) as Record<string, any>;
  // Publish-only enrichment errors must not leak under injected aliases.
  ctx.errors = filterInjectAliasErrors(ctx.errors, publish.keyAliasPrefix, publish.typenameAlias);
}

/**
 * After mutation dataflow: stash a raw clone for keyed stubs, strip gateway
 * aliases from `ctx.data`, and drop inject-only errors. Dispatch waits until
 * {@link flushQueryPlanPublish} after client projection succeeds.
 */
export function runQueryPlanPublish(
  plan: QueryPlan,
  ctx: BackboneExecutionContext,
  request: ExecutionRequest,
): MaybePromise<void> {
  const publish = plan.publish;
  if (!publish || plan.operation.operation !== 'mutation') {
    return;
  }

  const publishFn = getStitchPublishResult(ctx.contextValue);

  // Failed non-null roots: strip only; do not dependencies publication.
  if (
    typeof publishFn !== 'function' ||
    Object.keys(ctx.data).length === 0 ||
    mutationRootWouldNullWhole(ctx)
  ) {
    stripAndFilterInjectErrors(plan, ctx, request);
    return;
  }

  if (ctx.contextValue != null && typeof ctx.contextValue === 'object') {
    const contextObj = ctx.contextValue as object;
    // Fresh epoch per staging so a later execution that reuses the same context
    // cannot flush this record (and its rootValue) against a different result.
    const epoch = Object.create(null) as object;
    stitchPublishEpochByContext.set(contextObj, epoch);
    pendingStitchPublishByEpoch.set(epoch, {
      publish,
      rawData: clonePlainPublishData(
        ctx.data,
        ctx.schema.getMutationType()!,
        ctx.operation.selectionSet,
        ctx.schema,
        ctx.fragments,
        ctx.clientResponseKeys,
      ) as Record<string, unknown>,
      schema: ctx.schema,
      requestDocument: request.document,
      operationName: request.operationName,
      variableValues: (ctx.variableValues ?? {}) as Record<string, unknown>,
      rootValue: request.rootValue,
    });
  }

  stripAndFilterInjectErrors(plan, ctx, request);
}

/**
 * Fire a pending publisher after client projection. Skips when projection
 * nulls the whole result (e.g. rejected non-null scalar serialize).
 */
export function flushQueryPlanPublish(
  context: unknown,
  result: ExecutionResult,
): MaybePromise<void> {
  if (context == null || typeof context !== 'object') {
    return;
  }
  const contextObj = context as object;
  const epoch = stitchPublishEpochByContext.get(contextObj);
  if (!epoch) {
    return;
  }
  stitchPublishEpochByContext.delete(contextObj);
  const pending = pendingStitchPublishByEpoch.get(epoch);
  pendingStitchPublishByEpoch.delete(epoch);
  if (!pending) {
    return;
  }

  if (result.data == null || typeof result.data !== 'object') {
    return;
  }

  const publishFn = getStitchPublishResult(context);
  if (typeof publishFn !== 'function') {
    return;
  }

  return handleMaybePromise(
    () =>
      publishFn({
        schema: pending.schema,
        data: result.data as Record<string, unknown>,
        rawData: pending.rawData,
        publish: pending.publish,
        requestDocument: pending.requestDocument,
        operationName: pending.operationName,
        context,
        variableValues: pending.variableValues,
        rootValue: pending.rootValue,
      }),
    () => undefined,
  );
}
