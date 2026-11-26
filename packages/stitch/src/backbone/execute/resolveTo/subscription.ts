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
import { asGetArgumentValuesVariables } from '../../../variableValues.js';
import { BackboneStatus, setBackboneStatus } from '../../backboneStatus.js';
import { executeDataflowPlan, finalizeRootResult } from '../../executeStitchPlan.js';
import type { BackboneExecutionContext, StitchPlan, StitchPlanNode } from '../../types.js';
import { cloneRecord, hydrateEventPayload } from '../hydrateEventPayload.js';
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
  } as unknown as GraphQLResolveInfo;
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
            hydrateEventPayload(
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
