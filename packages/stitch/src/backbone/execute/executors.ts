import { requestRawResponse } from '@graphql-tools/executor-common';
import { getBatchingExecutor } from '@graphql-tools/batch-execute';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import type { ExecutionRequest, Executor } from '@graphql-tools/utils';
import { isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { RAW_HOP_OPT_IN } from '../tape/flags.js';

/** Same fallback as classic `delegateToSchema` when request context is absent. */
const GLOBAL_CONTEXT: Record<string, any> = {};

/**
 * Per-request context → per-rootValue loader isolation.
 * `mergeRequests` keeps only the first `rootValue`; distinct roots must not
 * share a DataLoader batch.
 */
const rootValueBatchContexts = new WeakMap<object, WeakMap<object, Record<string, any>>>();
const primitiveRootBatchContexts = new WeakMap<
  object,
  Map<string | number | boolean, Record<string, any>>
>();

function batchContextForRoot(
  context: Record<string, any>,
  rootValue: unknown,
): Record<string, any> {
  if (rootValue == null) {
    return context;
  }
  if (typeof rootValue === 'object') {
    let byRoot = rootValueBatchContexts.get(context);
    if (byRoot == null) {
      byRoot = new WeakMap();
      rootValueBatchContexts.set(context, byRoot);
    }
    let isolated = byRoot.get(rootValue as object);
    if (isolated == null) {
      isolated = Object.create(null) as Record<string, any>;
      byRoot.set(rootValue as object, isolated);
    }
    return isolated;
  }
  let byPrim = primitiveRootBatchContexts.get(context);
  if (byPrim == null) {
    byPrim = new Map();
    primitiveRootBatchContexts.set(context, byPrim);
  }
  const primKey = rootValue as string | number | boolean;
  let isolated = byPrim.get(primKey);
  if (isolated == null) {
    isolated = Object.create(null) as Record<string, any>;
    byPrim.set(primKey, isolated);
  }
  return isolated;
}

/**
 * Subgraph executor as configured on the Subschema. When `batch` is enabled,
 * wrap with {@link getBatchingExecutor} (same as classic `delegateToSchema`) so
 * same-tick hops that share an executor — including across subschema configs —
 * coalesce on one DataLoader keyed by request context. Distinct `rootValue`s
 * get isolated loaders so `mergeRequests` cannot keep only the first root.
 */
export function getSubschemaExecutor(
  subschema: Subschema,
  context?: Record<string, any> | null,
): Executor {
  const base: Executor = subschema.executor ?? createDefaultExecutor(subschema.schema);
  let executor: Executor;
  if (!subschema.batch) {
    executor = base;
  } else {
    const batchingOptions = subschema.batchingOptions;
    const sharedContext = context ?? GLOBAL_CONTEXT;
    executor = function batchedSubschemaExecutor(request: ExecutionRequest) {
      const root = request.rootValue !== undefined ? request.rootValue : subschema.rootValue;
      const batchContext = batchContextForRoot(sharedContext, root);
      return getBatchingExecutor(
        batchContext,
        base,
        batchingOptions?.dataLoaderOptions,
        batchingOptions?.extensionsReducer,
        batchingOptions?.defer ?? subschema.defer,
      )(request);
    };
  }
  // Idea B: opt in to raw HTTP bytes on every hop; object merge still parses on
  // first `data` access. No-op for executors that ignore the flag.
  if (!RAW_HOP_OPT_IN) {
    return executor;
  }
  return function rawOptInExecutor(request: ExecutionRequest) {
    return executor(requestRawResponse(request));
  };
}

/**
 * Hive Parallel pattern: only real promises enter `Promise.all`. Sync
 * completions stay sync - never `Promise.resolve` every job (extra microtasks).
 */
export function awaitMaybePromises(jobs: ReadonlyArray<MaybePromise<unknown>>): MaybePromise<void> {
  const promises: PromiseLike<unknown>[] = [];
  for (const job of jobs) {
    if (isPromise(job)) {
      promises.push(job);
    }
  }
  if (promises.length === 0) {
    return;
  }
  if (promises.length === 1) {
    return Promise.resolve(promises[0]!).then(() => {
      /* drain */
    });
  }
  return Promise.all(promises).then(() => {
    /* drain */
  });
}

/**
 * Like `awaitMaybePromises` but preserves per-job values. Sync slots are kept
 * as-is; only promise slots are awaited and filled back by index.
 */
export function allMaybePromises<T>(jobs: ReadonlyArray<MaybePromise<T>>): MaybePromise<T[]> {
  const results: T[] = new Array(jobs.length);
  const promises: PromiseLike<T>[] = [];
  const indices: number[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]!;
    if (isPromise(job)) {
      promises.push(job);
      indices.push(i);
    } else {
      results[i] = job as T;
    }
  }
  if (promises.length === 0) {
    return results;
  }
  return Promise.all(promises).then(resolved => {
    for (let k = 0; k < resolved.length; k++) {
      results[indices[k]!] = resolved[k]!;
    }
    return results;
  });
}
