import {
  getArgumentValues,
  getNamedType,
  GraphQLError,
  isAbstractType,
  isObjectType,
  type ExecutionResult,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { getDefinedRootType } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { asGetArgumentValuesVariables } from '../../../variableValues.js';
import { BackboneStatus, setBackboneStatus } from '../../backboneStatus.js';
import { executeDataflowPlan, finalizeRootResult } from '../../executeStitchPlan.js';
import type { BackboneExecutionContext, StitchPlan, StitchPlanNode } from '../../types.js';
import { extractResolveToResult } from './write.js';

type PubSubSubscribeNode = Extract<StitchPlanNode, { kind: 'PubSubSubscribe' }>;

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

/** Unwrap Parallel/Condition wrappers to the root PubSubSubscribe hop, if any. */
export function findRootPubSubSubscribe(node: StitchPlanNode): PubSubSubscribeNode | null {
  if (node.kind === 'PubSubSubscribe') {
    return node;
  }
  if (node.kind === 'Parallel') {
    for (const child of node.nodes) {
      const found = findRootPubSubSubscribe(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Sequence') {
    for (const child of node.nodes) {
      const found = findRootPubSubSubscribe(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Condition') {
    return (
      (node.ifClause ? findRootPubSubSubscribe(node.ifClause) : null) ??
      (node.elseClause ? findRootPubSubSubscribe(node.elseClause) : null)
    );
  }
  return null;
}

export function planHasPubSubSubscribe(node: StitchPlanNode): boolean {
  return findRootPubSubSubscribe(node) != null;
}

function buildSubscribeInfoStub(
  schema: GraphQLSchema,
  node: PubSubSubscribeNode,
  ctx: BackboneExecutionContext,
): GraphQLResolveInfo {
  const parentType = getDefinedRootType(schema, 'subscription');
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
 * Subscribe once, then per event write the payload under `responseKey`, run
 * {@link PubSubSubscribeNode.continue} (entity Fetch/BatchFetch hydration), and
 * yield a projected {@link ExecutionResult}.
 */
export function executePubSubSubscribe(
  schema: GraphQLSchema,
  plan: StitchPlan,
  node: PubSubSubscribeNode,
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

  const parentType = getDefinedRootType(schema, 'subscription');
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

  return {
    [Symbol.asyncIterator]() {
      const iter = source[Symbol.asyncIterator]();
      let closed = false;

      const nextEvent = async (): Promise<IteratorResult<ExecutionResult>> => {
        if (closed) {
          return { done: true, value: undefined as any };
        }
        for (;;) {
          const step = await iter.next();
          if (step.done) {
            closed = true;
            return { done: true, value: undefined as any };
          }
          let payload = step.value;
          if (filterFn && !filterFn(payload, args, ctx.contextValue, info)) {
            continue;
          }
          payload = stampEventTypename(extractResolveToResult(payload, node.result), field?.type);

          // Fresh root bag per event (continue hops write relative to parent).
          ctx.data = {};
          ctx.errors = [];
          ctx.entityByRepHash = new Map();
          ctx.abortRemainingHops = false;
          ctx.data[node.responseKey] = payload;

          setBackboneStatus(ctx.contextValue, BackboneStatus.EXECUTING);
          try {
            if (node.continue) {
              await Promise.resolve(executeDataflowPlan(node.continue, ctx));
            }
          } finally {
            setBackboneStatus(ctx.contextValue, BackboneStatus.HYDRATED);
          }

          return { done: false, value: finalizeRootResult(ctx) };
        }
      };

      return {
        next: nextEvent,
        async return() {
          closed = true;
          if (typeof iter.return === 'function') {
            await iter.return();
          }
          return { done: true, value: undefined as any };
        },
        async throw(err: unknown) {
          closed = true;
          if (typeof iter.throw === 'function') {
            await iter.throw(err);
          }
          throw err;
        },
      };
    },
  };
}

/** Sync helper used by tests that only need one planned payload write. */
export function applyPubSubEventPayload(
  schema: GraphQLSchema,
  node: PubSubSubscribeNode,
  ctx: BackboneExecutionContext,
  payload: unknown,
): MaybePromise<ExecutionResult> {
  const parentType = getDefinedRootType(schema, 'subscription');
  const field = parentType.getFields()[node.fieldNode.name.value];
  const value = stampEventTypename(extractResolveToResult(payload, node.result), field?.type);
  ctx.data = {};
  ctx.errors = [];
  ctx.entityByRepHash = new Map();
  ctx.data[node.responseKey] = value;
  return handleMaybePromise(
    () => (node.continue ? executeDataflowPlan(node.continue, ctx) : undefined),
    () => finalizeRootResult(ctx),
  );
}
