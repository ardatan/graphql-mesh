import {
  getArgumentValues,
  getNamedType,
  getNullableType,
  GraphQLError,
  isAbstractType,
  isListType,
  isNonNullType,
  isObjectType,
  OperationTypeNode,
  type ExecutionResult,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { applyPubSubSelection, toPubSubTopicKey } from '@graphql-mesh/json-selection';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { getGraphQLResolveInfo, type StitchingInfo } from '@graphql-tools/delegate';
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
import { lazyVariableErrors } from '../../lazyVariables.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  QueryPlanNodes,
  QueryPlanSubscriptionNode,
} from '../../types.js';
import { executeDataflowPlan } from '../dataflow.js';
import { createEntityReuseStore } from '../entityReuse.js';
import {
  hydrateEventPayload,
  isTypeResolutionError,
  prepareEventParentsForContinue,
  stampEventTypename,
} from '../hydrateEventPayload.js';
import { finalizeRootResult } from '../mergeResults.js';
import { ensureUsedVariableValues } from '../variables.js';
import { parseResolveToResultSegments } from './write.js';

type SubscriptionNode = QueryPlanSubscriptionNode;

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

/**
 * Prefer JSONSelection `selection` when set; otherwise legacy dotted `result`.
 */
function projectPubSubPayload(
  payload: unknown,
  node: SubscriptionNode,
  args: Record<string, any>,
  contextValue: unknown,
  /** GraphQL parent for `$this` (operation rootValue on Subscription-root fields). */
  thisValue: unknown = {},
): unknown {
  if (node.selection) {
    return applyPubSubSelection(node.selection, payload, {
      thisValue,
      args,
      context: contextValue,
      env: typeof process !== 'undefined' ? process.env : {},
    });
  }
  return extractPubSubResult(payload, node.result);
}

/**
 * Version-appropriate variable values for `info` and `getArgumentValues`.
 * Materialize through the execute lazy bag (plan-compiled coercers), then shape
 * for GraphQL 16/17. Sources for GQL17 nested literals come from plan coercer
 * types, not a second `getVariableValues` pass.
 */
function subscriptionVariableValues(schema: GraphQLSchema, ctx: BackboneExecutionContext): any {
  const defs = ctx.operation.variableDefinitions;
  if (defs?.length) {
    ensureUsedVariableValues(
      defs.map(d => d.variable.name.value),
      ctx.variableValues,
      ctx.variableCoercers,
    );
  }
  return variableValuesForSubscription(schema, defs, ctx.variableValues, {
    wireValues: ctx.wireVariableValues,
    // Prefer plan-built sources when coercers exist so GQL17 replaceVariables
    // gets signature.type. Reuse request sources only when there is no plan map.
    sources: ctx.variableCoercers == null ? ctx.variableSources : undefined,
    variableCoercers: ctx.variableCoercers,
  });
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
 * Type-resolution / stamp failures belong on the event result (path-located),
 * not as a terminal stream error that closes the source.
 */
function eventTypeResolutionFailure(
  node: SubscriptionNode,
  fieldType: GraphQLOutputType | undefined,
  err: unknown,
): ExecutionResult {
  const path = [node.responseKey];
  let error: GraphQLError;
  if (err instanceof GraphQLError) {
    error =
      err.path == null || err.path.length === 0
        ? new GraphQLError(err.message, {
            nodes: err.nodes ?? [node.fieldNode],
            source: err.source,
            positions: err.positions,
            path,
            originalError: err.originalError ?? err,
            extensions: err.extensions,
          })
        : err;
  } else {
    error = new GraphQLError(err instanceof Error ? err.message : String(err), {
      nodes: [node.fieldNode],
      path,
      originalError: err instanceof Error ? err : undefined,
    });
  }
  if (fieldType != null && isNonNullType(fieldType)) {
    return { data: null, errors: [error] };
  }
  return { data: { [node.responseKey]: null }, errors: [error] };
}

function abstractValueMissingConcreteType(
  schema: GraphQLSchema,
  abstractType: ReturnType<typeof getNamedType>,
  value: unknown,
): boolean {
  if (!isAbstractType(abstractType)) {
    return false;
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return true;
  }
  const typename = (value as Record<string, unknown>).__typename;
  if (typeof typename !== 'string') {
    return true;
  }
  const concrete = schema.getType(typename);
  return !(isObjectType(concrete) && schema.isSubType(abstractType, concrete));
}

/**
 * After stamping, NonNull abstract roots and NonNull abstract list items that
 * still lack a concrete runtime type become path-located event errors (before
 * interface projection would invent a usable shape). List failures complete at
 * each boundary: a bad `events[0][0]` under `[[Event!]]!` nulls the inner list
 * and keeps sibling lists; `[Event!]!` still nulls the root.
 */
function abstractEventMissingConcreteType(
  schema: GraphQLSchema,
  node: SubscriptionNode,
  fieldType: GraphQLOutputType | undefined,
  payload: unknown,
): ExecutionResult | undefined {
  if (fieldType == null) {
    return undefined;
  }
  const errors: GraphQLError[] = [];
  const pushMissing = (path: Array<string | number>, namedName: string) => {
    errors.push(
      new GraphQLError(
        `Abstract type "${namedName}" must resolve to an Object type at runtime for field "${node.responseKey}".`,
        {
          nodes: [node.fieldNode],
          path,
        },
      ),
    );
  };

  const complete = (
    type: GraphQLOutputType,
    value: unknown,
    path: Array<string | number>,
  ): unknown => {
    if (isNonNullType(type)) {
      if (value == null) {
        const named = getNamedType(type);
        if (isAbstractType(named)) {
          pushMissing(path, named.name);
        }
        return null;
      }
      const inner = type.ofType;
      // Event! leaf: require a concrete runtime type after stamp.
      if (!isListType(getNullableType(inner)) && !isNonNullType(inner)) {
        const named = getNamedType(inner);
        if (isAbstractType(named) && abstractValueMissingConcreteType(schema, named, value)) {
          pushMissing(path, named.name);
          return null;
        }
        return value;
      }
      return complete(inner, value, path);
    }
    if (isListType(type)) {
      if (!Array.isArray(value)) {
        return value;
      }
      const itemType = type.ofType;
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        const itemPath = [...path, i];
        const item = complete(itemType, value[i], itemPath);
        if (item == null && isNonNullType(itemType)) {
          // NonNull item failure nulls the entire list (GraphQL list completion).
          return null;
        }
        out.push(item);
      }
      return out;
    }
    // Nullable abstracts may stay typeless for interface projection.
    return value;
  };

  // Singular NonNull abstract root (Event!).
  if (isNonNullType(fieldType) && !isListType(getNullableType(fieldType))) {
    const named = getNamedType(fieldType);
    if (isAbstractType(named) && abstractValueMissingConcreteType(schema, named, payload)) {
      return eventTypeResolutionFailure(
        node,
        fieldType,
        new GraphQLError(
          `Abstract type "${named.name}" must resolve to an Object type at runtime for field "${node.responseKey}".`,
          {
            nodes: [node.fieldNode],
            path: [node.responseKey],
          },
        ),
      );
    }
    return undefined;
  }

  // Lists with NonNull abstract items ([Event!]!, [[Event!]], …).
  if (!(isListType(getNullableType(fieldType)) || isListType(fieldType))) {
    return undefined;
  }

  const completed = complete(fieldType, payload, [node.responseKey]);
  if (!errors.length) {
    return undefined;
  }
  if (completed == null && isNonNullType(fieldType)) {
    return { data: null, errors };
  }
  return {
    data: { [node.responseKey]: completed },
    errors,
  };
}

type SubscriptionCancelHandle = {
  isCancelled: () => boolean;
  /** Register an in-flight event ctx so return() can set abortRemainingNodes. */
  track: (ctx: BackboneExecutionContext) => () => void;
};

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
  args: Record<string, any> = Object.create(null),
  execution?: QueryPlanNodes,
  continueFlattenPaths: readonly PathSegment[][] = [],
  cancel?: SubscriptionCancelHandle,
): MaybePromise<ExecutionResult> {
  // Resolvers that read `info.rootValue` (e.g. envelope `kind` via `result`)
  // need the published event, not the request-level root. filterBy keeps the
  // setup stub from `buildSubscribeInfoStub`. Attach v17 helpers so async
  // resolveType / isTypeOf can read getAbortSignal / getAsyncHelpers.
  const eventInfo = getGraphQLResolveInfo({
    ...info,
    rootValue: rawPayload,
  })!;
  const stampItemErrors: GraphQLError[] = [];
  return handleMaybePromise(
    () =>
      stampEventTypename(
        projectPubSubPayload(rawPayload, node, args, baseCtx.contextValue, baseCtx.rootValue ?? {}),
        fieldType,
        baseCtx.schema,
        baseCtx.contextValue,
        eventInfo,
        {
          alwaysClone: true,
          stampConcrete: true,
          onItemError: (pathIndices, error) => {
            stampItemErrors.push(
              error instanceof GraphQLError && error.path != null && error.path.length > 0
                ? error
                : new GraphQLError(error instanceof Error ? error.message : String(error), {
                    nodes: [node.fieldNode],
                    path: [node.responseKey, ...pathIndices],
                    originalError: error instanceof Error ? error : undefined,
                  }),
            );
          },
        },
      ),
    payload => {
      if (cancel?.isCancelled()) {
        return { data: null };
      }
      const missingConcrete = abstractEventMissingConcreteType(
        baseCtx.schema,
        node,
        fieldType,
        payload,
      );
      if (missingConcrete) {
        return missingConcrete;
      }
      const ctx: BackboneExecutionContext = {
        ...baseCtx,
        data: { [node.responseKey]: payload },
        errors: [...stampItemErrors],
        entityByRepHash: createEntityReuseStore(),
        entityForks: undefined,
        abortRemainingNodes: false,
      };
      const untrack = cancel?.track(ctx);

      setBackboneStatus(ctx.contextValue, BackboneStatus.EXECUTING);
      return handleMaybePromise(
        () => {
          if (cancel?.isCancelled()) {
            ctx.abortRemainingNodes = true;
            return undefined;
          }
          // Missing-field hydration keeps event payload leaves (e.g. edfs publishes
          // name/price; only review needs entity resolution) and recurses into
          // nested merged stubs (Review.content) like classic pubsub did through
          // graphql-js + defaultMergedResolver. Nested gateway-local nodes
          // (@resolveTo / Island) and their follow-ups run afterwards via
          // node.continue.
          const stitchingInfo = getStitchingInfo(ctx.schema);
          if (stitchingInfo != null) {
            return handleMaybePromise(
              () =>
                hydrateEventPayload(
                  ctx.data[node.responseKey],
                  ctx.contextValue as Record<string, any>,
                  eventInfo,
                  stitchingInfo,
                  node.fieldNodesByField,
                  {
                    onTypeError: error => {
                      ctx.errors.push(error);
                    },
                  },
                  node.hydrateSelection,
                  node.hydrateDepSelections,
                ),
              hydrated => {
                if (cancel?.isCancelled()) {
                  ctx.abortRemainingNodes = true;
                  return undefined;
                }
                ctx.data[node.responseKey] = hydrated;
                if (execution == null || execution.nodes.length === 0) {
                  return undefined;
                }
                ctx.concreteNodes = execution.concreteNodes;
                ctx.planNodes = execution.nodes;
                prepareEventParentsForContinue(
                  ctx.data,
                  node.responseKey,
                  continueFlattenPaths,
                  eventInfo,
                  node.hydrateSelection,
                );
                return executeDataflowPlan(execution, ctx);
              },
            );
          }
          if (execution == null || execution.nodes.length === 0) {
            return undefined;
          }
          ctx.concreteNodes = execution.concreteNodes;
          ctx.planNodes = execution.nodes;
          return executeDataflowPlan(execution, ctx);
        },
        () => {
          untrack?.();
          if (cancel?.isCancelled()) {
            ctx.abortRemainingNodes = true;
            return { data: null };
          }
          // Projection resolveType may read the published envelope as rootValue
          // (ctx.projectionExecutionRoot); no result Symbol handoff needed.
          ctx.projectionExecutionRoot = rawPayload;
          const finalized = finalizeRootResult(ctx);
          ctx.projectionExecutionRoot = undefined;
          return finalized;
        },
        // Node / source-read failures stay rejected so the pull loop can
        // terminate and close the source. Tagged type-resolution failures that
        // bubble past every nullable boundary become a null-data event so the
        // subscription stays open for later events.
        err => {
          untrack?.();
          if (isTypeResolutionError(err)) {
            return eventTypeResolutionFailure(node, fieldType, err);
          }
          throw err instanceof Error ? err : new Error(String(err));
        },
        () => {
          setBackboneStatus(ctx.contextValue, BackboneStatus.HYDRATED);
        },
      );
    },
    err => eventTypeResolutionFailure(node, fieldType, err),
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

/** Variable coercion request errors omit `data` so GraphQL over HTTP can 400. */
function variableCoercionRequestFailure(errors: readonly GraphQLError[]): ExecutionResult {
  for (const error of errors) {
    const existingHttp = error.extensions?.http;
    Object.defineProperty(error, 'extensions', {
      value: {
        ...error.extensions,
        http: {
          ...(existingHttp != null && typeof existingHttp === 'object' ? existingHttp : {}),
          status: 400,
        },
      },
    });
  }
  return { errors: [...errors] };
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
  execution?: QueryPlanNodes,
  continueFlattenPaths: readonly PathSegment[][] = [],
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
    // Materialize used vars before opening the source. Invalid directive /
    // argument variables must not reach pubsub.subscribe.
    const coercionErrors = lazyVariableErrors(ctx.variableValues);
    if (coercionErrors != null) {
      return variableCoercionRequestFailure(coercionErrors);
    }
    args =
      field != null && node.needsArgumentValues !== false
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
    const topic = toPubSubTopicKey(stringInterpolator.parse(node.pubsubTopic, resolverData));
    if (topic === undefined) {
      throw new GraphQLError(
        `pubsubTopic "${node.pubsubTopic}" resolved to undefined; provide the missing args or use an explicit topic string`,
        {
          nodes: [node.fieldNode],
          extensions: { code: 'PUBSUB_TOPIC_UNDEFINED' },
        },
      );
    }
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

  // Cancellation is closed over below; onEvent reads the live flag so a stamp
  // that settles after return() skips hydration / continuation work. In-flight
  // event contexts receive abortRemainingNodes so continue nodes stop pumping.
  let streamCancelled = false;
  const activeEventCtxs = new Set<BackboneExecutionContext>();
  const cancel: SubscriptionCancelHandle = {
    isCancelled: () => streamCancelled,
    track: eventCtx => {
      activeEventCtxs.add(eventCtx);
      return () => {
        activeEventCtxs.delete(eventCtx);
      };
    },
  };
  const onEvent = (rawPayload: unknown): MaybePromise<ExecutionResult> =>
    applyEventAndContinue(
      node,
      ctx,
      info,
      rawPayload,
      field?.type,
      args,
      execution,
      continueFlattenPaths,
      cancel,
    );

  // One pull loop for filtered and unfiltered streams: events can resolve
  // after return(), filterBy may be async, and a failed hydration ends the
  // stream (closing the source) instead of leaking its listener.
  return {
    [Symbol.asyncIterator]() {
      // `closed`: this iterator view cancelled (return() / throw() / terminal
      // error). `streamCancelled` is shared across iterator views so a cancel
      // on A also drops delivery for B waiting on the same event stamp.
      // `sourceEnded`: the source finished; it only stops new pulls, events
      // already accepted still finish hydration unless cancelled.
      let closed = false;
      let sourceEnded = false;
      const markClosed = () => {
        closed = true;
        streamCancelled = true;
        for (const eventCtx of activeEventCtxs) {
          eventCtx.abortRemainingNodes = true;
        }
      };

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
        markClosed();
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
            if (closed || streamCancelled) {
              return done();
            }
            return handleMaybePromise(
              () => accepts(step.value),
              accepted => {
                if (closed || streamCancelled) {
                  return done();
                }
                if (!accepted) {
                  // The source finished while the predicate was pending:
                  // nothing left to pull. Shared cancel must not start another
                  // pull on the shared source.
                  return sourceEnded || streamCancelled ? done() : pull();
                }
                return handleMaybePromise(
                  () => onEvent(step.value),
                  // return() on any iterator view may land mid-hydration: drop
                  // the event for every view that shares streamCancelled.
                  value => (closed || streamCancelled ? done() : { done: false as const, value }),
                  // A rejection after cancellation must not terminate again.
                  // Source-read failures stay on the terminal path; type-stamp
                  // failures are converted to event results inside onEvent.
                  err => (closed || streamCancelled ? done() : terminate(err)),
                );
              },
            );
          },
          // The source's own read failed: release it unless already cancelled.
          err => (closed || streamCancelled ? done() : terminate(err)),
        );

      return {
        next(): Promise<IteratorResult<ExecutionResult>> {
          if (closed || streamCancelled || sourceEnded) {
            return fakePromise(done());
          }
          const result = pull();
          return isPromise(result) ? result : fakePromise(result);
        },
        return(): Promise<IteratorResult<ExecutionResult>> {
          markClosed();
          return fakePromise(handleMaybePromise(closeSource, done));
        },
        // Native async boundary: even fully synchronous cleanup yields a
        // rejected promise, never a synchronous throw.
        async throw(err: unknown): Promise<IteratorResult<ExecutionResult>> {
          markClosed();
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
