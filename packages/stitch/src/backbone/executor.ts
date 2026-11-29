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
import { buildStitchPlan } from './buildStitchPlan.js';
import { COERCED_VARIABLE_VALUES, executeStitchPlan } from './executeStitchPlan.js';
import { projectDataToOperation } from './projectResult.js';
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
function documentHasDeferOrStream(request: ExecutionRequest): boolean {
  const operation = getOperationASTFromRequest(request);
  if (operation == null) {
    return false;
  }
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
    fragments: EMPTY_FRAGMENTS,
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

/** Sentinel incomplete plan when the request has no selectable operation. */
const MISSING_OPERATION_PLAN: StitchPlan = Object.freeze({
  operation: null as any,
  fragments: EMPTY_FRAGMENTS,
  root: EMPTY_PARALLEL,
  incomplete: true,
  incompleteReasons: Object.freeze(['Missing operation']) as unknown as string[],
});

function getCachedPlan(schema: GraphQLSchema, request: ExecutionRequest): StitchPlan {
  const operation = getOperationASTFromRequest(request);
  if (!operation) {
    return MISSING_OPERATION_PLAN;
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
  schema: GraphQLSchema | undefined = request.info?.schema,
): ReturnType<Executor<Record<string, any>>> {
  if (schema == null) {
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
    return createDefaultExecutor(schema)(request);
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

  const plan = getCachedPlan(schema, request);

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
    // executeStitchPlan shallow-copies variables into its own live map — pass
    // the request through; no executor-level wrapper/copy.
    () => executeStitchPlan(schema, plan, request),
    (result: ExecutionResult) => {
      if (isAsyncIterable(result)) {
        return result;
      }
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
      const projectionVars: Record<string, any> = {
        ...(handoff != null ? handoff : (request.variables ?? {})),
      };
      for (const def of operation.variableDefinitions ?? []) {
        ensureVariableValue(projectionVars, def.variable.name.value, plan.variableDefaults);
      }
      projectDataToOperation(
        schema,
        operation,
        plan.fragments,
        projectionVars,
        result,
        request.context,
        request.info != null,
      );
      return result;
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
