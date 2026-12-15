import {
  GraphQLError,
  Kind,
  type DocumentNode,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { executorFromSchema, getFragmentsFromDocument } from '@graphql-tools/executor';
import {
  getOperationASTFromRequest,
  isAsyncIterable,
  memoize1,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import { handleMaybePromise, mapAsyncIterator } from '@whatwg-node/promise-helpers';
import { buildStitchPlan } from './buildStitchPlan.js';
import { planHasSubscription } from './execute/resolveTo/subscription.js';
import { EXECUTION_ROOT } from './execute/runtimeTypename.js';
import { WIRE_ALREADY_PROJECTED } from './execute/symbols.js';
import { COERCED_VARIABLE_VALUES, executeStitchPlan } from './executeStitchPlan.js';
import { planAllowsInPlaceWireProjection } from './project/inPlaceWire.js';
import { completedDataForStitchPlanPublish, projectDataToOperation } from './projectResult.js';
import { flushStitchPlanPublish } from './pubsub/publish/run.js';
import { isRawForwardResult } from './rawForward/index.js';
import { ensureVariableValue } from './runIf.js';
import { EMPTY_FRAGMENTS, EMPTY_PARALLEL, type StitchPlan } from './types.js';

/**
 * Pure schema introspection only (`__schema` / `__type` / `__typename` roots)
 * on the selected operation. Mixed docs (e.g. `color` + `__type`) must use the
 * stitch plan — treating any `__type` as introspection would
 * `createDefaultExecutor` → re-enter root proxies → stack overflow.
 * Returns false when no operation is selected.
 */
function isSchemaIntrospectionOperation(
  operation: ReturnType<typeof getOperationASTFromRequest> | null | undefined,
): boolean {
  if (operation == null) {
    return false;
  }
  let sawIntrospection = false;
  let sawOther = false;
  for (const sel of operation.selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      // Root fragments / spreads → not a pure introspection op.
      sawOther = true;
      continue;
    }
    const name = sel.name.value;
    if (name === '__schema' || name === '__type' || name === '__typename') {
      sawIntrospection = true;
    } else {
      sawOther = true;
    }
  }
  return sawIntrospection && !sawOther;
}

/**
 * True when the *selected* operation (or a fragment reachable from it) uses
 * `@defer` / `@stream`. Unrelated operations / unreachable fragments must not
 * force the default-executor incremental path.
 */
const deferOrStreamByOperation = new WeakMap<OperationDefinitionNode, boolean>();

function documentHasDeferOrStream(request: ExecutionRequest): boolean {
  const operation = getOperationASTFromRequest(request);
  if (operation == null) {
    return false;
  }
  const cached = deferOrStreamByOperation.get(operation);
  if (cached != null) {
    return cached;
  }
  const has = documentHasDeferOrStreamUncached(request, operation);
  deferOrStreamByOperation.set(operation, has);
  return has;
}

function documentHasDeferOrStreamUncached(
  request: ExecutionRequest,
  operation: OperationDefinitionNode,
): boolean {
  const fragments = getFragmentsFromDocument(request.document);
  const visitedFrags = new Set<string>();
  const stack = [...operation.selectionSet.selections];
  const hasIncremental = (directives: readonly { name: { value: string } }[] | undefined) =>
    directives?.some(d => d.name.value === 'defer' || d.name.value === 'stream') === true;

  if (hasIncremental(operation.directives)) {
    return true;
  }
  while (stack.length) {
    const sel = stack.pop()!;
    if (hasIncremental('directives' in sel ? sel.directives : undefined)) {
      return true;
    }
    if ((sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) && sel.selectionSet) {
      stack.push(...sel.selectionSet.selections);
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const name = sel.name.value;
      if (visitedFrags.has(name)) {
        continue;
      }
      visitedFrags.add(name);
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      if (hasIncremental(frag.directives)) {
        return true;
      }
      stack.push(...frag.selectionSet.selections);
    }
  }
  return false;
}

/** Same key fusion sets on request context with the per-request active labels. */
const OVERRIDE_LABELS_CONTEXT_KEY = Symbol.for('hive.gateway.overrideLabels');

/** schema → document → Map keyed by `${operationName}::${sortedLabels}`. */
const plansBySchema = new WeakMap<GraphQLSchema, WeakMap<DocumentNode, Map<string, StitchPlan>>>();

function getCachedPlan(
  schema: GraphQLSchema,
  request: ExecutionRequest,
  operation: OperationDefinitionNode,
): StitchPlan {
  const operationName = request.operationName ?? '';
  const activeLabels = request.context?.[OVERRIDE_LABELS_CONTEXT_KEY];
  const sortedLabels = activeLabels ? JSON.stringify([...activeLabels].sort()) : '';
  const key = `${operationName}::${sortedLabels}`;

  let byDocument = plansBySchema.get(schema);
  if (!byDocument) {
    byDocument = new WeakMap();
    plansBySchema.set(schema, byDocument);
  }
  let cache = byDocument.get(request.document);
  if (!cache) {
    cache = new Map();
    byDocument.set(request.document, cache);
  }
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }
  const fragments = getFragmentsFromDocument(request.document);
  const plan = buildStitchPlan(schema, operation, fragments, activeLabels);
  cache.set(key, plan);
  return plan;
}

/**
 * Shared stitching backbone executor — no per-schema instance stored.
 * Schema: explicit `schema` arg, else `request.info.schema`. Plan / locals /
 * progressive-override come from that schema's stitchingInfo.
 */
export function executor(
  request: ExecutionRequest,
  schema: GraphQLSchema | undefined = request.info?.schema,
): ReturnType<Executor<Record<string, any>>> {
  if (schema == null) {
    throw new GraphQLError('executor requires a schema (pass schema arg or request.info.schema)', {
      extensions: { code: 'BACKBONE_MISSING_SCHEMA' },
    });
  }

  const operation = getOperationASTFromRequest(request);

  if (isSchemaIntrospectionOperation(operation) || documentHasDeferOrStream(request)) {
    return executorFromSchema(schema)(request);
  }

  if (operation == null) {
    return {
      data: null,
      errors: [
        new GraphQLError('Could not determine the GraphQL operation to execute.', {
          extensions: { code: 'BACKBONE_MISSING_OPERATION' },
        }),
      ],
    };
  }

  const plan = getCachedPlan(schema, request, operation);

  // Classic subscription path (user-supplied additionalResolvers subscriptions)
  // when the plan has no first-class Subscription hop.
  if (
    operation.operation === 'subscription' &&
    (!planHasSubscription(plan.root) || plan.incomplete)
  ) {
    return executorFromSchema(schema)(request);
  }

  if (plan.incomplete) {
    // Dedupe: the same @resolveTo / ownership miss can be recorded from multiple
    // planLocalFieldIsland entry points (e.g. nested + continue), which used to
    // render as "reason; reason" in one GraphQLError.
    const reasons = [...plan.incompleteReasons];
    return {
      data: null,
      errors: [
        new GraphQLError(`Incomplete stitch plan: ${reasons.join('; ') || 'unknown'}`, {
          extensions: { code: 'INCOMPLETE_STITCH_PLAN' },
        }),
      ],
    };
  }

  return handleMaybePromise(
    // executeStitchPlan shallow-copies variables into its own live map — pass
    // the request through; no executor-level wrapper/copy.
    () => executeStitchPlan(schema, plan, request),
    (result: ExecutionResult | AsyncIterable<ExecutionResult>) => {
      if (isAsyncIterable(result)) {
        // Subscription: project each event before yielding (1:1; filterBy skip
        // stays in execute/resolveTo/subscription — mapAsyncIterator cannot drop).
        return mapAsyncIterator(result, (event: ExecutionResult) => {
          const handoff = (event as any)[COERCED_VARIABLE_VALUES] as
            Record<string, any> | undefined;
          if (handoff != null) {
            delete (event as any)[COERCED_VARIABLE_VALUES];
          }
          const projectionVars: Record<string, any> = {
            ...(handoff != null ? handoff : (request.variables ?? {})),
          };
          for (const def of operation.variableDefinitions ?? []) {
            ensureVariableValue(projectionVars, def.variable.name.value, plan.variableDefaults);
          }
          const executionRoot =
            event != null && typeof event === 'object' && EXECUTION_ROOT in event
              ? (event as any)[EXECUTION_ROOT]
              : request.rootValue;
          if (event != null && typeof event === 'object' && EXECUTION_ROOT in event) {
            delete (event as any)[EXECUTION_ROOT];
          }
          projectDataToOperation(
            schema,
            operation,
            plan.fragments,
            projectionVars,
            event,
            request.context,
            request.info != null,
            executionRoot,
            plan.projection,
            plan.variableDefaults,
            request.info == null && planAllowsInPlaceWireProjection(plan.root),
          );
          return event;
        });
      }
      // Only verified single-hop queries can carry the lazy serializer.
      if (isRawForwardResult(result)) return result;
      // Always project: lifts ExternalObject / unpathed errors into
      // ExecutionResult.errors (unavailable-subgraph). Root-proxy requests
      // (`request.info`) keep local root leaves gateway-internal; direct
      // executor clients receive serialized wire values.
      // Reuse execute's coerced bag (handoff) — never call buildDualVariableBags
      // again. Coerce-failure also hands off an empty bag so valid scalars are
      // not parseValue'd a second time. Missing handoff → raw request vars
      // (no second coerce); executeStitchPlan always attaches the Symbol.
      const handoff = (result as any)[COERCED_VARIABLE_VALUES] as Record<string, any> | undefined;
      if (handoff != null) {
        delete (result as any)[COERCED_VARIABLE_VALUES];
      }
      const alreadyProjected = (result as any)[WIRE_ALREADY_PROJECTED] === true;
      if (alreadyProjected) {
        delete (result as any)[WIRE_ALREADY_PROJECTED];
      }
      const projectionVars: Record<string, any> = {
        ...(handoff != null ? handoff : (request.variables ?? {})),
      };
      for (const def of operation.variableDefinitions ?? []) {
        ensureVariableValue(projectionVars, def.variable.name.value, plan.variableDefaults);
      }
      // Wire fusion: finalize already projected. Root-proxy still projects here.
      if (!alreadyProjected) {
        projectDataToOperation(
          schema,
          operation,
          plan.fragments,
          projectionVars,
          result,
          request.context,
          request.info != null,
          request.rootValue,
          plan.projection,
          plan.variableDefaults,
          request.info == null && planAllowsInPlaceWireProjection(plan.root),
        );
      }
      // Publish after projection so rejected non-null scalars never reach the
      // broker. Root-proxy keeps raw local leaves on `result` for graphql-js;
      // flush sees a completed/serialized copy so subscribers match the client.
      const publishData = completedDataForStitchPlanPublish(
        schema,
        operation,
        plan.fragments,
        projectionVars,
        result,
        plan.projection,
      );
      const publishResult = publishData === result.data ? result : { ...result, data: publishData };
      return handleMaybePromise(
        () => flushStitchPlanPublish(request.context, publishResult),
        () => result,
        () => result,
      );
    },
  );
}

/**
 * Schema-bound {@link executor} (memoized per schema). Calls
 * `executor(request, schema)` — does not mutate `info.schema`.
 * Does not install root proxies — call {@link installRootProxyingResolvers} /
 * `stitchSchemas` for that.
 */
export const getBackboneExecutorBySchema = memoize1(function getBackboneExecutorBySchema(
  schema: GraphQLSchema,
): Executor {
  return ((request: ExecutionRequest) => executor(request, schema)) as Executor;
});
