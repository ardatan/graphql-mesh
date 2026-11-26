import {
  getArgumentValues,
  getNamedType,
  GraphQLError,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  OperationTypeNode,
  type ExecutionResult,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  fakePromise,
  fakeRejectPromise,
  handleMaybePromise,
  isPromise,
  mapAsyncIterator,
  type MaybePromise,
} from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from '../../../getStitchingInfo.js';
import { resolveLocalFieldResult } from '../../../resolveLocalFieldResult.js';
import { asGetArgumentValuesVariables } from '../../../variableValues.js';
import { BackboneStatus, setBackboneStatus } from '../../backboneStatus.js';
import { executeDataflowPlan, finalizeRootResult } from '../../executeStitchPlan.js';
import type { BackboneExecutionContext, StitchPlan, StitchPlanNode } from '../../types.js';
import { extractResolveToResult } from './write.js';

type SubscriptionNode = Extract<StitchPlanNode, { kind: 'Subscription' }>;

type MeshPubSubLike = {
  subscribe(topic: string): AsyncIterable<unknown>;
};

function getContextPubSub(contextValue: unknown): MeshPubSubLike | undefined {
  if (contextValue == null || typeof contextValue !== 'object') {
    return undefined;
  }
  const ps = (contextValue as { pubsub?: MeshPubSubLike }).pubsub;
  if (ps != null && typeof ps.subscribe === 'function') {
    return ps;
  }
  return undefined;
}

function compileFilterBy(
  filterBy: string,
): (root: unknown, args: Record<string, any>, context: unknown, info: unknown) => boolean {
  try {
    // Same expression surface as classic additionalResolvers pubsub filterBy.
    // eslint-disable-next-line no-new-func
    return new Function('root', 'args', 'context', 'info', `return ${filterBy};`) as (
      root: unknown,
      args: Record<string, any>,
      context: unknown,
      info: unknown,
    ) => boolean;
  } catch (e) {
    throw new GraphQLError(
      `Error while parsing filterBy expression "${filterBy}" for @resolveTo(pubsubTopic): ${
        e instanceof Error ? e.message : String(e)
      }`,
      { extensions: { code: 'PUBSUB_FILTERBY_PARSE' } },
    );
  }
}

/**
 * Entity Fetch parents need `__typename` for concrete merge types
 * (`matchEntityParent` rejects typeless object parents). Stamp the field's
 * named return type when the event payload is a plain object without one.
 */
function stampEventTypename(payload: unknown, fieldType: GraphQLOutputType | undefined): unknown {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  // Event-owned copy: in-memory pubsubs hand the same (possibly frozen) object
  // to every subscriber, and hydration writes into the record.
  const owned = cloneRecord(payload as Record<string, unknown>);
  if (typeof owned.__typename === 'string' || fieldType == null) {
    return owned;
  }
  const named = getNamedType(fieldType);
  if (isObjectType(named) && !isAbstractType(named)) {
    owned.__typename = named.name;
  }
  return owned;
}

/** Unwrap Parallel/Condition wrappers to the root Subscription hop, if any. */
export function findRootSubscription(node: StitchPlanNode): SubscriptionNode | null {
  if (node.kind === 'Subscription') {
    return node;
  }
  if (node.kind === 'Parallel') {
    for (const child of node.nodes) {
      const found = findRootSubscription(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Sequence') {
    for (const child of node.nodes) {
      const found = findRootSubscription(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Condition') {
    return (
      (node.ifClause ? findRootSubscription(node.ifClause) : null) ??
      (node.elseClause ? findRootSubscription(node.elseClause) : null)
    );
  }
  return null;
}

export function planHasSubscription(node: StitchPlanNode): boolean {
  return findRootSubscription(node) != null;
}

function buildSubscribeInfoStub(
  schema: GraphQLSchema,
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
): GraphQLResolveInfo {
  // OperationTypeNode enum (not string) — required for graphql@16 types.
  const parentType = getDefinedRootType(schema, OperationTypeNode.SUBSCRIPTION);
  const field = parentType.getFields()[node.fieldNode.name.value];
  return {
    ...(ctx.infoStub as GraphQLResolveInfo),
    fieldName: node.fieldNode.name.value,
    fieldNodes: [node.fieldNode],
    returnType: field?.type ?? (undefined as any),
    parentType,
    path: { prev: undefined, key: node.responseKey, typename: parentType.name },
    schema,
    fragments: ctx.fragments,
    rootValue: ctx.rootValue,
    operation: ctx.operation,
    variableValues: ctx.variableValues as GraphQLResolveInfo['variableValues'],
  };
}

/**
 * Shallow own-property copy that keeps prototype, symbols and non-enumerable
 * annotations (ExternalObject markers) and drops frozen / read-only flags, so
 * hydration can write into an event-owned record without touching the
 * publisher's object (shared across subscribers by in-memory pubsubs).
 */
function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    descriptor.configurable = true;
    if ('value' in descriptor) {
      descriptor.writable = true;
    }
    Object.defineProperty(out, key, descriptor);
  }
  return out;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Classic pubsub walks nested fields through defaultMergedResolver after the
 * root payload resolve. Backbone Subscription finalizes the data bag without
 * that walk — so Product-level resolveLocalFieldResult alone leaves nested
 * stubs (e.g. review: { id }) without Review.content. Recurse like the
 * gateway default: missing-field merge per nested merged return type.
 */
function hydrateSubscriptionFieldValue(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<unknown> {
  const returnTypeName = getNamedType(info.returnType).name;
  const provided = stitchingInfo.localFields?.get(returnTypeName);
  return handleMaybePromise(
    () =>
      stitchingInfo.mergedTypes[returnTypeName] != null
        ? resolveLocalFieldResult(value, context, info, stitchingInfo, provided)
        : value,
    hydrated => hydrateNestedSelections(hydrated, context, info, stitchingInfo),
  );
}

function hydrateNestedSelections(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<unknown> {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    // resolveLocalFieldResult maps lists to per-item (possibly pending) values.
    const settle = (items: unknown[]): MaybePromise<unknown[]> => {
      const mapped = items.map(item => hydrateNestedSelections(item, context, info, stitchingInfo));
      return mapped.some(isPromise) ? Promise.all(mapped) : mapped;
    };
    return value.some(isPromise) ? Promise.all(value).then(settle) : settle(value);
  }
  if (isPromise(value)) {
    return value;
  }

  const concreteType = resolveConcreteType(
    info.schema,
    getNamedType(info.returnType),
    value as Record<string, unknown>,
  );
  if (concreteType == null) {
    return value;
  }
  const objectValue = value as Record<string, unknown>;
  const fieldNodes = collectCompositeFieldNodes(
    info.fieldNodes.flatMap(fieldNode => fieldNode.selectionSet?.selections ?? []),
    concreteType,
    info,
  );
  const fields = concreteType.getFields();
  const writes: Array<[string, unknown]> = [];
  let chain: MaybePromise<void>;
  for (const fieldNode of fieldNodes) {
    const field = fields[fieldNode.name.value];
    if (field == null) {
      continue;
    }
    const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
    // Publishers cannot know subscriber aliases: payload is keyed by schema
    // field name, the alias only names the response position.
    const payloadKey = hasOwn(objectValue, responseKey)
      ? responseKey
      : hasOwn(objectValue, fieldNode.name.value)
        ? fieldNode.name.value
        : undefined;
    if (payloadKey == null || objectValue[payloadKey] == null) {
      continue;
    }
    const nestedInfo = buildNestedSubscribeInfo(
      info,
      fieldNode,
      concreteType,
      field.type,
      responseKey,
    );
    const previous = chain;
    chain = handleMaybePromise(
      () => previous,
      () =>
        handleMaybePromise(
          () =>
            hydrateSubscriptionFieldValue(
              objectValue[payloadKey],
              context,
              nestedInfo,
              stitchingInfo,
            ),
          hydrated => {
            if (hydrated !== objectValue[payloadKey]) {
              writes.push([payloadKey, hydrated]);
            }
          },
        ),
    );
  }
  return handleMaybePromise(
    () => chain,
    () => {
      if (!writes.length) {
        return objectValue;
      }
      const owned = cloneRecord(objectValue);
      for (const [key, hydrated] of writes) {
        owned[key] = hydrated;
      }
      return owned;
    },
  );
}

/**
 * Concrete object type of an event record: the declared object type, or the
 * event's `__typename` when the field returns an interface / union. Without a
 * usable `__typename`, interfaces fall back to their own fields; unions yield
 * nothing to walk.
 */
function resolveConcreteType(
  schema: GraphQLSchema,
  declared: GraphQLNamedType,
  value: Record<string, unknown>,
): GraphQLObjectType | GraphQLInterfaceType | undefined {
  if (isObjectType(declared)) {
    return declared;
  }
  if (!isAbstractType(declared)) {
    return undefined;
  }
  const typename = value.__typename;
  if (typeof typename === 'string') {
    const candidate = schema.getType(typename);
    if (isObjectType(candidate) && schema.isSubType(declared, candidate)) {
      return candidate;
    }
  }
  return isInterfaceType(declared) ? declared : undefined;
}

function fragmentApplies(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  const condition = schema.getType(typeConditionName);
  if (condition == null) {
    return false;
  }
  if (condition === concreteType) {
    return true;
  }
  if (isObjectType(concreteType)) {
    return isAbstractType(condition) && schema.isSubType(condition, concreteType);
  }
  return (
    isInterfaceType(condition) && concreteType.getInterfaces().some(i => i.name === condition.name)
  );
}

/**
 * Composite field selections (response key deduped, sub-selections merged)
 * that apply to the event's concrete type, flattening fragments.
 */
function collectCompositeFieldNodes(
  selections: readonly SelectionNode[],
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
  info: GraphQLResolveInfo,
  into = new Map<string, FieldNode>(),
): FieldNode[] {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.selectionSet == null) {
        continue;
      }
      const responseKey = selection.alias?.value ?? selection.name.value;
      const existing = into.get(responseKey);
      into.set(
        responseKey,
        existing?.selectionSet == null
          ? selection
          : {
              ...existing,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [
                  ...existing.selectionSet.selections,
                  ...selection.selectionSet.selections,
                ],
              },
            },
      );
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (fragmentApplies(info.schema, selection.typeCondition?.name.value, concreteType)) {
        collectCompositeFieldNodes(selection.selectionSet.selections, concreteType, info, into);
      }
    } else {
      const fragment = info.fragments[selection.name.value];
      if (
        fragment != null &&
        fragmentApplies(info.schema, fragment.typeCondition.name.value, concreteType)
      ) {
        collectCompositeFieldNodes(fragment.selectionSet.selections, concreteType, info, into);
      }
    }
  }
  return [...into.values()];
}

function buildNestedSubscribeInfo(
  parentInfo: GraphQLResolveInfo,
  fieldNode: FieldNode,
  parentType: GraphQLObjectType | GraphQLInterfaceType,
  returnType: GraphQLOutputType,
  responseKey: string,
): GraphQLResolveInfo {
  return {
    ...parentInfo,
    fieldName: fieldNode.name.value,
    fieldNodes: [fieldNode],
    returnType,
    // ResolveInfo.parentType is typed as object; interface parents still work at runtime.
    parentType: parentType as GraphQLObjectType,
    path: {
      prev: parentInfo.path,
      key: responseKey,
      typename: parentType.name,
    },
  };
}

/**
 * Write one event payload under `responseKey`, hydrate missing entity fields
 * (classic pubsub merge: keep event leaves, fetch only missing / nested), and
 * finalize. Shared by the 1:1 map path and the filterBy skip loop.
 *
 * Each event owns its root bag: overlapping `next()` calls hydrate and
 * finalize independently.
 */
function applyEventAndContinue(
  node: SubscriptionNode,
  baseCtx: BackboneExecutionContext,
  info: GraphQLResolveInfo,
  rawPayload: unknown,
  fieldType: GraphQLOutputType | undefined,
): MaybePromise<ExecutionResult> {
  const payload = stampEventTypename(extractResolveToResult(rawPayload, node.result), fieldType);
  const ctx: BackboneExecutionContext = {
    ...baseCtx,
    data: { [node.responseKey]: payload },
    errors: [],
    entityByRepHash: new Map(),
    entityForks: undefined,
    abortRemainingHops: false,
  };

  setBackboneStatus(ctx.contextValue, BackboneStatus.EXECUTING);
  return handleMaybePromise(
    () => {
      // Missing-field hydration keeps event payload leaves (e.g. edfs publishes
      // name/price; only review needs entity resolution) and recurses into
      // nested merged stubs (Review.content) like classic pubsub did through
      // graphql-js + defaultMergedResolver. The planned `continue` Fetch tree
      // re-fetches owned leaves and would overwrite the event, so it only runs
      // for schemas without stitching info.
      const stitchingInfo = getStitchingInfo(ctx.schema);
      if (stitchingInfo != null) {
        return handleMaybePromise(
          () =>
            hydrateSubscriptionFieldValue(
              ctx.data[node.responseKey],
              ctx.contextValue as Record<string, any>,
              info,
              stitchingInfo,
            ),
          hydrated => {
            ctx.data[node.responseKey] = hydrated;
          },
        );
      }
      return node.continue ? executeDataflowPlan(node.continue, ctx) : undefined;
    },
    () => finalizeRootResult(ctx),
    undefined,
    () => {
      setBackboneStatus(ctx.contextValue, BackboneStatus.HYDRATED);
    },
  );
}

/**
 * Subscribe once, then per event write the payload under `responseKey`, run
 * {@link SubscriptionNode.continue} (entity Fetch/BatchFetch hydration), and
 * yield a projected {@link ExecutionResult}.
 */
export function executeSubscription(
  schema: GraphQLSchema,
  _plan: StitchPlan,
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
): AsyncIterable<ExecutionResult> {
  const pubsub = getContextPubSub(ctx.contextValue);
  if (pubsub == null) {
    throw new GraphQLError(
      '@resolveTo(pubsubTopic) requires context.pubsub (Mesh PubSub) on the subscription request',
      {
        nodes: [node.fieldNode],
        extensions: { code: 'PUBSUB_MISSING' },
      },
    );
  }

  const parentType = getDefinedRootType(schema, OperationTypeNode.SUBSCRIPTION);
  const field = parentType.getFields()[node.fieldNode.name.value];
  const args =
    field != null
      ? getArgumentValues(field, node.fieldNode, asGetArgumentValuesVariables(ctx.variableValues))
      : Object.create(null);
  const info = buildSubscribeInfoStub(schema, node, ctx);
  const resolverData = {
    root: ctx.rootValue,
    args,
    context: ctx.contextValue,
    info,
    env: typeof process !== 'undefined' ? process.env : {},
  };
  const topic = stringInterpolator.parse(node.pubsubTopic, resolverData);
  const filterFn = node.filterBy ? compileFilterBy(node.filterBy) : undefined;
  const source = pubsub.subscribe(topic);

  const onEvent = (rawPayload: unknown): MaybePromise<ExecutionResult> =>
    applyEventAndContinue(node, ctx, info, rawPayload, field?.type);

  // No filter: 1:1 map (mapAsyncIterator). filterBy must skip — custom pull.
  if (!filterFn) {
    return mapAsyncIterator(source, onEvent);
  }

  return {
    [Symbol.asyncIterator]() {
      const iter = source[Symbol.asyncIterator]();
      let closed = false;

      const nextEvent = (): Promise<IteratorResult<ExecutionResult>> => {
        if (closed) {
          return fakePromise({ done: true, value: undefined as any });
        }
        const pull = (): MaybePromise<IteratorResult<ExecutionResult>> =>
          handleMaybePromise(
            () => iter.next(),
            step => {
              if (step.done) {
                closed = true;
                return { done: true as const, value: undefined as any };
              }
              // return() may land while this pull was pending: do not filter
              // or hydrate for a consumer that already left.
              if (closed) {
                return { done: true as const, value: undefined as any };
              }
              if (!filterFn(step.value, args, ctx.contextValue, info)) {
                // Skip filtered events (mapAsyncIterator is 1:1 and cannot drop).
                return pull();
              }
              return handleMaybePromise(
                () => onEvent(step.value),
                value => ({ done: false as const, value }),
              );
            },
          );
        const result = pull();
        return isPromise(result) ? result : fakePromise(result);
      };

      return {
        next: nextEvent,
        return(): Promise<IteratorResult<ExecutionResult>> {
          closed = true;
          if (typeof iter.return === 'function') {
            return fakePromise(
              handleMaybePromise(
                () => iter.return!(),
                () => ({ done: true as const, value: undefined as any }),
              ),
            );
          }
          return fakePromise({ done: true, value: undefined as any });
        },
        throw(err: unknown): Promise<IteratorResult<ExecutionResult>> {
          closed = true;
          const closeSource =
            typeof iter.throw === 'function'
              ? () => iter.throw!(err)
              : typeof iter.return === 'function'
                ? () => iter.return!()
                : undefined;
          if (closeSource == null) {
            return fakeRejectPromise(err);
          }
          // Always release the source (listener / queue) before surfacing err.
          const rejectWithErr = () => fakeRejectPromise<IteratorResult<ExecutionResult>>(err);
          return handleMaybePromise(closeSource, rejectWithErr, rejectWithErr) as Promise<
            IteratorResult<ExecutionResult>
          >;
        },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    },
  };
}

/** Sync helper used by tests that only need one planned payload write. */
export function applySubscriptionEventPayload(
  schema: GraphQLSchema,
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
  payload: unknown,
): MaybePromise<ExecutionResult> {
  const parentType = getDefinedRootType(schema, OperationTypeNode.SUBSCRIPTION);
  const field = parentType.getFields()[node.fieldNode.name.value];
  const info = buildSubscribeInfoStub(schema, node, ctx);
  return applyEventAndContinue(node, ctx, info, payload, field?.type);
}
