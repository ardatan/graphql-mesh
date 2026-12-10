import { getBatchingExecutor } from '@graphql-tools/batch-execute';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import type { Executor } from '@graphql-tools/utils';
import { isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';

/** Same fallback as classic `delegateToSchema` when request context is absent. */
const GLOBAL_CONTEXT: Record<string, any> = {};

/**
 * Subgraph executor as configured on the Subschema. When `batch` is enabled,
 * wrap with {@link getBatchingExecutor} (same as classic `delegateToSchema`) so
 * same-tick hops that share an executor — including across subschema configs —
 * coalesce on one DataLoader keyed by request context.
 */
export function getSubschemaExecutor(
  subschema: Subschema,
  context?: Record<string, any> | null,
): Executor {
  let executor: Executor = subschema.executor ?? createDefaultExecutor(subschema.schema);
  if (subschema.batch) {
    const batchingOptions = subschema.batchingOptions;
    executor = getBatchingExecutor(
      context ?? GLOBAL_CONTEXT,
      executor,
      batchingOptions?.dataLoaderOptions,
      batchingOptions?.extensionsReducer,
      batchingOptions?.defer ?? subschema.defer,
    );
  }
  return executor;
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
