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
  type GraphQLFieldMap,
  type GraphQLInterfaceType,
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
  const obj = payload as Record<string, unknown>;
  if (typeof obj.__typename === 'string') {
    return payload;
  }
  if (fieldType == null) {
    return payload;
  }
  const named = getNamedType(fieldType);
  if (isObjectType(named) && !isAbstractType(named)) {
    return { ...obj, __typename: named.name };
  }
  return payload;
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
    hydrated => hydrateNestedMergedSelections(hydrated, context, info, stitchingInfo),
  );
}

function hydrateNestedMergedSelections(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<unknown> {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const mapped = value.map(item =>
      hydrateNestedMergedSelections(item, context, info, stitchingInfo),
    );
    if (mapped.some(isPromise)) {
      return Promise.all(mapped);
    }
    return mapped;
  }

  const parentType = getNamedType(info.returnType);
  if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
    return value;
  }

  const objectValue = value as Record<string, unknown>;
  const fields = parentType.getFields();
  const selections = info.fieldNodes.flatMap(fn => fn.selectionSet?.selections ?? []);
  return applyNestedSelectionHydration(
    objectValue,
    selections,
    parentType,
    fields,
    context,
    info,
    stitchingInfo,
  );
}

function applyNestedSelectionHydration(
  objectValue: Record<string, unknown>,
  selections: readonly SelectionNode[],
  parentType: GraphQLObjectType | GraphQLInterfaceType,
  fields: GraphQLFieldMap<any, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<Record<string, unknown>> {
  let chain: MaybePromise<void>;
  const thenVoid = (step: () => MaybePromise<unknown>): void => {
    chain = handleMaybePromise(
      () => chain,
      () => handleMaybePromise(step, () => undefined),
    );
  };
  for (const selection of selections) {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const cond = selection.typeCondition?.name.value;
      if (cond != null && cond !== parentType.name) {
        // Concrete fragment on a different type — skip (event is stamped concrete).
        continue;
      }
      thenVoid(() =>
        applyNestedSelectionHydration(
          objectValue,
          selection.selectionSet.selections,
          parentType,
          fields,
          context,
          info,
          stitchingInfo,
        ),
      );
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = info.fragments[selection.name.value];
      if (fragment == null) {
        continue;
      }
      const cond = fragment.typeCondition.name.value;
      if (cond !== parentType.name) {
        continue;
      }
      thenVoid(() =>
        applyNestedSelectionHydration(
          objectValue,
          fragment.selectionSet.selections,
          parentType,
          fields,
          context,
          info,
          stitchingInfo,
        ),
      );
      continue;
    }
    if (selection.kind !== Kind.FIELD || selection.selectionSet == null) {
      continue;
    }
    const field = fields[selection.name.value];
    if (field == null) {
      continue;
    }
    const namedReturn = getNamedType(field.type);
    if (
      (!isObjectType(namedReturn) &&
        !isInterfaceType(namedReturn) &&
        !isAbstractType(namedReturn)) ||
      stitchingInfo.mergedTypes[namedReturn.name] == null
    ) {
      continue;
    }
    const responseKey = selection.alias?.value ?? selection.name.value;
    if (!Object.prototype.hasOwnProperty.call(objectValue, responseKey)) {
      continue;
    }
    const nestedInfo = buildNestedSubscribeInfo(
      info,
      selection,
      parentType,
      field.type,
      responseKey,
    );
    thenVoid(() =>
      handleMaybePromise(
        () =>
          hydrateSubscriptionFieldValue(
            objectValue[responseKey],
            context,
            nestedInfo,
            stitchingInfo,
          ),
        hydrated => {
          objectValue[responseKey] = hydrated;
        },
      ),
    );
  }
  return handleMaybePromise(
    () => chain,
    () => objectValue,
  );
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
 */
function applyEventAndContinue(
  node: SubscriptionNode,
  ctx: BackboneExecutionContext,
  info: GraphQLResolveInfo,
  rawPayload: unknown,
  fieldType: GraphQLOutputType | undefined,
): MaybePromise<ExecutionResult> {
  const payload = stampEventTypename(extractResolveToResult(rawPayload, node.result), fieldType);
  // Fresh root bag per event (continue hops write relative to parent).
  ctx.data = {};
  ctx.errors = [];
  ctx.entityByRepHash = new Map();
  ctx.abortRemainingHops = false;
  ctx.data[node.responseKey] = payload;

  setBackboneStatus(ctx.contextValue, BackboneStatus.EXECUTING);
  return handleMaybePromise(
    () => {
      // Prefer missing-field hydration so event payload leaves win (e.g. edfs
      // publishes name/price; only review needs entity resolution). Planned
      // continue Fetches re-fetch owned leaves and overwrite the event.
      // Recurse into nested merged stubs (Review.content) — classic pubsub did
      // this via graphql-js + defaultMergedResolver after the root resolve.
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
          if (typeof iter.throw === 'function') {
            return fakePromise(
              handleMaybePromise(
                () => iter.throw!(err),
                () => {
                  throw err;
                },
                () => {
                  throw err;
                },
              ),
            );
          }
          return fakeRejectPromise(err);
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
