import {
  GraphQLError,
  Kind,
  type DocumentNode,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { getFragmentsFromDocument } from '@graphql-tools/executor';
import {
  getOperationASTFromRequest,
  isAsyncIterable,
  memoize1,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { buildStitchPlan, coerceOperationVariables } from './buildStitchPlan.js';
import { executeStitchPlan } from './executeStitchPlan.js';
import { projectDataToOperation } from './projectResult.js';
import { ensureVariableValue } from './runIf.js';
import type { StitchPlan } from './types.js';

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

function documentHasDeferOrStream(request: ExecutionRequest): boolean {
  for (const def of request.document.definitions) {
    if (def.kind !== Kind.OPERATION_DEFINITION && def.kind !== Kind.FRAGMENT_DEFINITION) {
      continue;
    }
    const stack = [...def.selectionSet.selections];
    while (stack.length) {
      const sel = stack.pop()!;
      if (
        'directives' in sel &&
        sel.directives?.some(d => d.name.value === 'defer' || d.name.value === 'stream')
      ) {
        return true;
      }
      if ((sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) && sel.selectionSet) {
        stack.push(...sel.selectionSet.selections);
      }
    }
  }
  return false;
}

/** Same key fusion sets on request context with the per-request active labels. */
const OVERRIDE_LABELS_CONTEXT_KEY = Symbol.for('hive.gateway.overrideLabels');

/** schema → document → Map keyed by `${operationName}::${sortedLabels}`. */
const plansBySchema = new WeakMap<GraphQLSchema, WeakMap<DocumentNode, Map<string, StitchPlan>>>();

/**
 * Prefer root-proxy `request.info`; otherwise a request-derived stand-in that
 * still exposes `operation` so handlers like
 * `(_l, _c, info) => info.operation.name?.value === 'Canary'` keep working.
 *
 * Pre-plan only: progressive-override handlers are sync (`=== true`); there is
 * no graphql-js execution lifecycle here, so `getAsyncHelpers().track` is a
 * deliberate no-op (same as experimental `stitch/src/executor.ts`). Abort
 * still forwards `request.signal` when present.
 */
function resolveInfoForProgressiveOverride(
  request: ExecutionRequest,
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
): GraphQLResolveInfo {
  if (request.info != null) {
    return request.info;
  }
  return {
    schema,
    operation,
    fieldName: '',
    fieldNodes: [],
    returnType: undefined as any,
    parentType: undefined as any,
    path: undefined as any,
    fragments: {},
    rootValue: request.rootValue,
    variableValues: request.variables ?? {},
    getAbortSignal: () => request.signal,
    getAsyncHelpers: () => ({
      promiseAll: Promise.all.bind(Promise),
      // No AsyncWorkTracker / completion hooks on this pre-plan stand-in.
      track: () => undefined,
    }),
  } as unknown as GraphQLResolveInfo;
}

/**
 * When no gateway `OVERRIDE_LABELS_CONTEXT_KEY` bag is on the request, evaluate
 * standalone `handleProgressiveOverride` against schema labels before planning.
 * Sync `true` only; async/throwing handlers are treated as inactive for the key.
 * `info` is real resolver info or a request-derived stand-in with `operation`.
 * Gateway bags stay authoritative when present.
 */
function resolveStandaloneActiveLabels(
  schema: GraphQLSchema,
  context: Record<string, any> | undefined,
  info: GraphQLResolveInfo,
): string[] {
  const stitchingInfo = schema.extensions?.stitchingInfo as
    | {
        overrideLabels?: ReadonlySet<string> | readonly string[];
        handleProgressiveOverride?: (
          label: string,
          context: any,
          info: GraphQLResolveInfo,
        ) => boolean;
      }
    | undefined;
  const overrideLabels =
    stitchingInfo?.overrideLabels ??
    (schema.extensions?.overrideLabels as ReadonlySet<string> | readonly string[] | undefined);
  const handler = stitchingInfo?.handleProgressiveOverride;
  if (overrideLabels == null || handler == null) {
    return [];
  }
  const enabled: string[] = [];
  for (const label of overrideLabels) {
    try {
      const on = handler(String(label), context ?? {}, info);
      if (on === true) {
        enabled.push(String(label));
      }
    } catch {
      // ignore async/throwing handlers for the cache key
    }
  }
  return enabled;
}

function getCachedPlan(schema: GraphQLSchema, request: ExecutionRequest): StitchPlan {
  const operation = getOperationASTFromRequest(request);
  if (!operation) {
    return {
      operation: operation as any,
      fragments: {},
      root: { kind: 'Parallel', nodes: [] },
      incomplete: true,
      incompleteReasons: ['Missing operation'],
    };
  }
  // Gateway bag (OVERRIDE_LABELS_CONTEXT_KEY) is authoritative when present —
  // including an empty Set (all labels off). When missing, evaluate standalone
  // progressive-override handlers before plan-cache lookup so decisions land
  // in the cache key and buildStitchPlan sees the same active set.
  // Materialize once so one-shot iterators are not exhausted by the cache key
  // before buildStitchPlan reads the same labels.
  const activeLabelsRaw = request.context?.[OVERRIDE_LABELS_CONTEXT_KEY];
  const activeLabels: string[] =
    activeLabelsRaw != null && typeof (activeLabelsRaw as any)[Symbol.iterator] === 'function'
      ? [...(activeLabelsRaw as Iterable<string>)].map(String)
      : resolveStandaloneActiveLabels(
          schema,
          request.context,
          resolveInfoForProgressiveOverride(request, schema, operation),
        );
  const operationName = request.operationName ?? '';
  // JSON array keeps label boundaries unambiguous (labels may contain commas).
  const sortedLabels = JSON.stringify([...activeLabels].sort());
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
  schema?: GraphQLSchema,
): ReturnType<Executor<Record<string, any>>> {
  const activeSchema = schema ?? request.info?.schema;
  if (activeSchema == null) {
    throw new GraphQLError('executor requires a schema (pass schema arg or request.info.schema)', {
      extensions: { code: 'BACKBONE_MISSING_SCHEMA' },
    });
  }

  const operation = getOperationASTFromRequest(request);

  if (
    isSchemaIntrospectionOperation(operation) ||
    (operation && operation.operation === 'subscription') ||
    documentHasDeferOrStream(request)
  ) {
    return createDefaultExecutor(activeSchema)(request);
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

  const plan = getCachedPlan(activeSchema, request);
  const op = operation;
  const coerced = coerceOperationVariables(op, request.variables ?? {});
  const requestWithCoercedVars: ExecutionRequest = {
    ...request,
    variables: coerced,
  };

  if (plan.incomplete) {
    return {
      data: null,
      errors: [
        new GraphQLError(
          `Incomplete stitch plan: ${plan.incompleteReasons.join('; ') || 'unknown'}`,
          { extensions: { code: 'INCOMPLETE_STITCH_PLAN' } },
        ),
      ],
    };
  }

  return handleMaybePromise(
    () => executeStitchPlan(activeSchema, plan, requestWithCoercedVars),
    (result: ExecutionResult) => {
      if (isAsyncIterable(result)) {
        return result;
      }
      // Always project: lifts ExternalObject / unpathed errors into
      // ExecutionResult.errors (unavailable-subgraph). Root-proxy requests
      // (`request.info`) keep local root leaves gateway-internal; direct
      // executor clients receive serialized wire values.
      const projectionErrors: GraphQLError[] = [];
      // Projection reads skip/include / args via getVariableValues — fill
      // defaults and drop Yoga ghosts on-demand for every declared name.
      for (const def of op.variableDefinitions ?? []) {
        ensureVariableValue(coerced, def.variable.name.value, plan.variableDefaults);
      }
      const data = projectDataToOperation(
        activeSchema,
        op,
        plan.fragments,
        coerced,
        result.data as any,
        requestWithCoercedVars.context,
        projectionErrors,
        request.info != null,
      ) as any;
      if (!projectionErrors.length) {
        return { ...result, data };
      }
      return {
        ...result,
        data,
        errors: [...(result.errors ?? []), ...projectionErrors],
      };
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
