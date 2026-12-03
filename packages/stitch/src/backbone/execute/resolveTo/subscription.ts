import {
  getArgumentValues,
  getNamedType,
  GraphQLError,
  isAbstractType,
  isInterfaceType,
  isLeafType,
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
  type MaybePromise,
} from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from '../../../getStitchingInfo.js';
import { variableValuesForSubscription } from '../../../variableValues.js';
import { BackboneStatus, setBackboneStatus } from '../../backboneStatus.js';
import { executeDataflowPlan, finalizeRootResult } from '../../executeStitchPlan.js';
import type { BackboneExecutionContext, StitchPlanNode, StitchPlanSchedule } from '../../types.js';
import {
  cloneRecord,
  defineDataProperty,
  hydrateEventPayload,
  prepareEventParentsForContinue,
} from '../hydrateEventPayload.js';
import { parseResolveToResultSegments } from './write.js';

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
): (
  root: unknown,
  args: Record<string, any>,
  context: unknown,
  info: unknown,
) => MaybePromise<unknown> {
  try {
    // Same expression surface as classic additionalResolvers pubsub filterBy.
    // eslint-disable-next-line no-new-func
    return new Function('root', 'args', 'context', 'info', `return ${filterBy};`) as (
      root: unknown,
      args: Record<string, any>,
      context: unknown,
      info: unknown,
    ) => MaybePromise<unknown>;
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
  if (payload == null || typeof payload !== 'object') {
    return payload;
  }
  const named = fieldType == null ? undefined : getNamedType(fieldType);
  // Leaf payloads (a Date for a custom scalar, JSON objects) go to their
  // serializer as published: a record copy would lose internal slots.
  if (named != null && isLeafType(named)) {
    return payload;
  }
  if (Array.isArray(payload)) {
    return payload.map(item => stampEventTypename(item, fieldType));
  }
  // Event-owned copy: in-memory pubsubs hand the same (possibly frozen) object
  // to every subscriber, and hydration / local hops write into the record.
  const owned = cloneRecord(payload as Record<string, unknown>);
  if (typeof owned.__typename === 'string' || named == null) {
    return owned;
  }
  if (isObjectType(named) && !isAbstractType(named)) {
    defineDataProperty(owned, '__typename', named.name);
  }
  return owned;
}

/**
 * Classic `additionalResolvers` pubsub `result` semantics (lodash `get`): a
 * root list maps the expression over its items, every other value is walked
 * by plain property access — `items.length` is the list length, not a
 * per-element lookup like the Fetch / BatchFetch list projection.
 */
function extractPubSubResult(payload: unknown, resultPath: string | undefined): unknown {
  const segments = parseResolveToResultSegments(resultPath, { preserveEmpty: true });
  if (!segments.length) {
    return payload;
  }
  const extract = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(extract);
    }
    // lodash `get` parity: the whole path is tried as a literal key first.
    if (value != null && typeof value === 'object' && resultPath! in value) {
      const literal = (value as Record<string, unknown>)[resultPath!];
      return literal === undefined ? null : literal;
    }
    let current: any = value;
    for (const segment of segments) {
      if (current == null) {
        return null;
      }
      current = current[segment];
    }
    return current === undefined ? null : current;
  };
  return extract(payload);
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

/** Version-appropriate variable values for `info` and `getArgumentValues`. */
function subscriptionVariableValues(schema: GraphQLSchema, ctx: BackboneExecutionContext): any {
  return variableValuesForSubscription(
    schema,
    ctx.operation.variableDefinitions,
    ctx.variableValues,
    { wireValues: ctx.wireVariableValues, sources: ctx.variableSources },
  );
}

function buildSubscribeInfoStub(
  schema: GraphQLSchema,
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
  variableValues: unknown,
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
    // Same shape the classic path hands to filterBy: v17 envelope, v16 flat map.
    variableValues,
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
  schedule?: StitchPlanSchedule,
): MaybePromise<ExecutionResult> {
  const payload = stampEventTypename(extractPubSubResult(rawPayload, node.result), fieldType);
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
      // graphql-js + defaultMergedResolver. Nested gateway-local hops
      // (@resolveTo / Island) and their follow-ups run afterwards via
      // node.continue.
      const stitchingInfo = getStitchingInfo(ctx.schema);
      if (stitchingInfo != null) {
        return handleMaybePromise(
          () =>
            hydrateEventPayload(
              ctx.data[node.responseKey],
              ctx.contextValue as Record<string, any>,
              info,
              stitchingInfo,
              node.fieldNodesByField,
            ),
          hydrated => {
            ctx.data[node.responseKey] = hydrated;
            if (!node.continue) {
              return undefined;
            }
            prepareEventParentsForContinue(ctx.data, node.responseKey, node.continue, info);
            return executeDataflowPlan(node.continue, ctx, schedule);
          },
        );
      }
      return node.continue ? executeDataflowPlan(node.continue, ctx, schedule) : undefined;
    },
    () => finalizeRootResult(ctx),
    undefined,
    () => {
      setBackboneStatus(ctx.contextValue, BackboneStatus.HYDRATED);
    },
  );
}

/**
 * Request-level failures (missing pubsub, bad filterBy, invalid arguments)
 * come back as results like BACKBONE_MISSING_OPERATION / INCOMPLETE_STITCH_PLAN,
 * keeping the error's code and details.
 */
function requestFailure(err: unknown, node: SubscriptionNode): ExecutionResult {
  const error =
    err instanceof GraphQLError
      ? err
      : new GraphQLError(err instanceof Error ? err.message : String(err), {
          nodes: [node.fieldNode],
          originalError: err instanceof Error ? err : undefined,
        });
  return { data: null, errors: [error] };
}

/**
 * Subscribe once, then per event write the payload under `responseKey`, run
 * {@link SubscriptionNode.continue} (entity Fetch/BatchFetch hydration), and
 * yield a projected {@link ExecutionResult}.
 */
export function executeSubscription(
  schema: GraphQLSchema,
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
  schedule?: StitchPlanSchedule,
): AsyncIterable<ExecutionResult> | ExecutionResult {
  const pubsub = getContextPubSub(ctx.contextValue);
  if (pubsub == null) {
    return requestFailure(
      new GraphQLError(
        '@resolveTo(pubsubTopic) requires context.pubsub (Mesh PubSub) on the subscription request',
        {
          nodes: [node.fieldNode],
          extensions: { code: 'PUBSUB_MISSING' },
        },
      ),
      node,
    );
  }

  const parentType = getDefinedRootType(schema, OperationTypeNode.SUBSCRIPTION);
  const field = parentType.getFields()[node.fieldNode.name.value];
  let info: GraphQLResolveInfo;
  let args: Record<string, any>;
  let variableValues: any;
  let filterFn: ReturnType<typeof compileFilterBy> | undefined;
  let iter: AsyncIterator<unknown>;
  try {
    variableValues = subscriptionVariableValues(schema, ctx);
    args =
      field != null
        ? getArgumentValues(field, node.fieldNode, variableValues)
        : Object.create(null);
    info = buildSubscribeInfoStub(schema, node, ctx, variableValues);
    const resolverData = {
      root: ctx.rootValue,
      args,
      context: ctx.contextValue,
      info,
      env: typeof process !== 'undefined' ? process.env : {},
    };
    const topic = stringInterpolator.parse(node.pubsubTopic, resolverData);
    filterFn = node.filterBy ? compileFilterBy(node.filterBy) : undefined;
    // Acquire the iterator here so a failing subscribe / iterator factory is a
    // request-level failure result, not an error at first consumption.
    iter = pubsub.subscribe(topic)[Symbol.asyncIterator]();
  } catch (err) {
    return requestFailure(err, node);
  }

  // Closing is idempotent across iterator views: terminate, return() and
  // throw() share one in-flight cleanup and the source's return() runs at most
  // once.
  let closing: MaybePromise<unknown> | undefined;
  let closeStarted = false;
  const closeSource = (): MaybePromise<unknown> => {
    if (!closeStarted) {
      closeStarted = true;
      closing = typeof iter.return === 'function' ? iter.return() : undefined;
    }
    return closing;
  };

  const onEvent = (rawPayload: unknown): MaybePromise<ExecutionResult> =>
    applyEventAndContinue(node, ctx, info, rawPayload, field?.type, schedule);

  // One pull loop for filtered and unfiltered streams: events can resolve
  // after return(), filterBy may be async, and a failed hydration ends the
  // stream (closing the source) instead of leaking its listener.
  return {
    [Symbol.asyncIterator]() {
      // `closed`: consumer cancelled (return() / throw() / terminal error) and
      // pending events are dropped. `sourceEnded`: the source finished; it only
      // stops new pulls, events already accepted still finish hydration.
      let closed = false;
      let sourceEnded = false;

      const done = (): IteratorResult<ExecutionResult> => ({
        done: true,
        value: undefined as any,
      });

      // Classic `withFilter`: await the predicate, accept only `true`, and
      // treat a throwing / rejecting predicate as "skip".
      const accepts = (event: unknown): MaybePromise<boolean> =>
        filterFn == null
          ? true
          : handleMaybePromise(
              () => filterFn(event, args, ctx.contextValue, info),
              result => result === true,
              () => false,
            );

      const terminate = (err: unknown): MaybePromise<never> => {
        closed = true;
        return handleMaybePromise(
          closeSource,
          () => {
            throw err;
          },
          () => {
            throw err;
          },
        );
      };

      const pull = (): MaybePromise<IteratorResult<ExecutionResult>> =>
        handleMaybePromise(
          () => iter.next(),
          step => {
            if (step.done) {
              sourceEnded = true;
              return done();
            }
            // return() may land while this pull was pending: do not filter or
            // hydrate for a consumer that already left.
            if (closed) {
              return done();
            }
            return handleMaybePromise(
              () => accepts(step.value),
              accepted => {
                if (closed) {
                  return done();
                }
                if (!accepted) {
                  // The source finished while the predicate was pending:
                  // nothing left to pull.
                  return sourceEnded ? done() : pull();
                }
                return handleMaybePromise(
                  () => onEvent(step.value),
                  // return() may land mid-hydration: drop the event, not deliver it.
                  value => (closed ? done() : { done: false as const, value }),
                  // A rejection after cancellation must not terminate again.
                  err => (closed ? done() : terminate(err)),
                );
              },
            );
          },
          // The source's own read failed: release it unless already cancelled.
          err => (closed ? done() : terminate(err)),
        );

      return {
        next(): Promise<IteratorResult<ExecutionResult>> {
          if (closed || sourceEnded) {
            return fakePromise(done());
          }
          const result = pull();
          return isPromise(result) ? result : fakePromise(result);
        },
        return(): Promise<IteratorResult<ExecutionResult>> {
          closed = true;
          return fakePromise(handleMaybePromise(closeSource, done));
        },
        // Native async boundary: even fully synchronous cleanup yields a
        // rejected promise, never a synchronous throw.
        async throw(err: unknown): Promise<IteratorResult<ExecutionResult>> {
          closed = true;
          // Always release the source (listener / queue) before surfacing err.
          // A source that handled throw() but reports done: false stays open.
          let finished = false;
          try {
            if (typeof iter.throw === 'function') {
              finished = (await iter.throw(err))?.done === true;
            }
          } catch {
            // throw() may reject without finishing the source: close it below.
          }
          if (!finished) {
            try {
              await closeSource();
            } catch {
              // Cleanup failures must not mask the original error.
            }
          }
          throw err;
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
  const info = buildSubscribeInfoStub(schema, node, ctx, subscriptionVariableValues(schema, ctx));
  return applyEventAndContinue(node, ctx, info, payload, field?.type);
}
