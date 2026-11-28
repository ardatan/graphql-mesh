import { GraphQLError, Kind, type DocumentNode, type GraphQLSchema } from 'graphql';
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
import type { StitchPlan } from './types.js';

/**
 * Pure schema introspection only (`__schema` / `__type` / `__typename` roots).
 * Mixed docs (e.g. `color` + `__type`) must use the stitch plan — treating any
 * `__type` as introspection would `createDefaultExecutor` → re-enter root
 * proxies → stack overflow.
 */
function isSchemaIntrospectionOperation(request: ExecutionRequest): boolean {
  let sawIntrospection = false;
  let sawOther = false;
  for (const def of request.document.definitions) {
    if (def.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }
    for (const sel of def.selectionSet.selections) {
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
  // Gateway owns which labels are active (sets OVERRIDE_LABELS_CONTEXT_KEY).
  // Stitch only reads the bag for plan cache + override field handlers.
  const activeLabelsRaw = request.context?.[OVERRIDE_LABELS_CONTEXT_KEY];
  const activeLabels: Iterable<string> =
    activeLabelsRaw != null && typeof (activeLabelsRaw as any)[Symbol.iterator] === 'function'
      ? (activeLabelsRaw as Iterable<string>)
      : new Set<string>();
  const operationName = request.operationName ?? '';
  const sortedLabels = [...activeLabels].map(String).sort().join(',');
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
    isSchemaIntrospectionOperation(request) ||
    (operation && operation.operation === 'subscription') ||
    documentHasDeferOrStream(request)
  ) {
    return createDefaultExecutor(activeSchema)(request);
  }

  const plan = getCachedPlan(activeSchema, request);
  const op = operation ?? plan.operation;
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
      return {
        ...result,
        data: projectDataToOperation(
          activeSchema,
          op,
          plan.fragments,
          coerced,
          result.data as any,
        ) as any,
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
