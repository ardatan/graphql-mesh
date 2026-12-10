import type DataLoader from 'dataloader';
import type { ExecutionRequest, Executor } from '@graphql-tools/utils';
import { createBatchingExecutor } from './createBatchingExecutor.js';

/**
 * Cache: context → executor → variantKey → batching executor.
 *
 * `memoize2of5` only WeakMap-keys the first two args and ignores the rest, so a
 * boolean `defer` / options / extensionsReducer cannot participate in that
 * helper. Use an explicit Map for the variant (and keep object identity for
 * context/executor).
 */
const cache = new WeakMap<Record<string, any>, WeakMap<Executor, Map<string, Executor>>>();

let nextFnId = 1;
const fnIds = new WeakMap<object, number>();

function idOf(value: unknown): string {
  if (value == null) {
    return '0';
  }
  if (typeof value === 'function' || typeof value === 'object') {
    let id = fnIds.get(value as object);
    if (id == null) {
      id = nextFnId++;
      fnIds.set(value as object, id);
    }
    return String(id);
  }
  return String(value);
}

/**
 * Distinguish loaders by defer flag, DataLoader options, and extensionsReducer
 * identity so a cache hit cannot ignore a second subschema's maxBatchSize /
 * reducer.
 */
function loaderVariantKey(
  dataLoaderOptions: DataLoader.Options<any, any, any> | undefined,
  extensionsReducer:
    | undefined
    | ((mergedExtensions: Record<string, any>, request: ExecutionRequest) => Record<string, any>),
  defer?: boolean,
): string {
  const deferKey = defer ? '1' : '0';
  if (dataLoaderOptions == null && extensionsReducer == null) {
    return deferKey;
  }
  const opts = dataLoaderOptions ?? {};
  const cacheFlag =
    opts.cache === false
      ? '0'
      : opts.cache === true
        ? '1'
        : opts.cache != null
          ? idOf(opts.cache)
          : '';
  return [
    deferKey,
    opts.maxBatchSize ?? '',
    cacheFlag,
    idOf(opts.cacheKeyFn),
    idOf(opts.batchScheduleFn),
    idOf(extensionsReducer),
  ].join('|');
}

export function getBatchingExecutor(
  context: Record<string, any>,
  executor: Executor,
  dataLoaderOptions?: DataLoader.Options<any, any, any> | undefined,
  extensionsReducer?:
    | undefined
    | ((mergedExtensions: Record<string, any>, request: ExecutionRequest) => Record<string, any>),
  defer?: boolean,
): Executor {
  let byExecutor = cache.get(context);
  if (!byExecutor) {
    byExecutor = new WeakMap();
    cache.set(context, byExecutor);
  }

  let byVariant = byExecutor.get(executor);
  if (!byVariant) {
    byVariant = new Map();
    byExecutor.set(executor, byVariant);
  }

  const variantKey = loaderVariantKey(dataLoaderOptions, extensionsReducer, defer);
  let batchingExecutor = byVariant.get(variantKey);
  if (!batchingExecutor) {
    batchingExecutor = createBatchingExecutor(
      executor,
      dataLoaderOptions,
      extensionsReducer,
      defer,
    );
    byVariant.set(variantKey, batchingExecutor);
  }
  return batchingExecutor;
}
