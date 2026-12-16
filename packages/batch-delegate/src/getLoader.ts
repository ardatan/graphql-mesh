import DataLoader from 'dataloader';
import { getNamedType, GraphQLList, print, type GraphQLSchema } from 'graphql';
import {
  delegateToSchema,
  getActualFieldNodes,
  type SubschemaConfig,
} from '@graphql-tools/delegate';
import { memoize1, memoize3, relocatedError } from '@graphql-tools/utils';
import { fakePromise } from '@whatwg-node/promise-helpers';
import { type BatchDelegateOptions } from './types.js';

const DEFAULT_ARGS_FROM_KEYS = (keys: ReadonlyArray<any>) => ({ ids: keys });

type NoFilesEntry = { noFiles: boolean; epoch: number };

type PendingMark = { noFiles: boolean; taken: boolean };

export type NoFilesTracker<K> = {
  record: (key: K, noFiles: boolean) => unknown;
  clearIfEpoch: (key: K, token: unknown) => void;
};

const noFilesTrackerByLoader = new WeakMap<DataLoader<any, any, any>, NoFilesTracker<any>>();

export function getNoFilesTracker<K>(loader: DataLoader<K, any, any>): NoFilesTracker<K> {
  return noFilesTrackerByLoader.get(loader)!;
}

/**
 * Record `noFiles` for the exact key(s) DataLoader will receive, then clear
 * leftover bookkeeping after the load settles (cache hits never reach batchFn).
 */
export function trackNoFilesForLoad<K>(
  loader: DataLoader<K, any, any>,
  key: K | ReadonlyArray<K>,
  noFiles: boolean,
  mode: 'load' | 'loadMany',
): () => void {
  const tracker = getNoFilesTracker(loader);
  if (mode === 'loadMany' && Array.isArray(key)) {
    const tokens = key.map(item => tracker.record(item as K, noFiles));
    return () => {
      for (let i = 0; i < key.length; i++) {
        tracker.clearIfEpoch(key[i] as K, tokens[i]);
      }
    };
  }
  const token = tracker.record(key as K, noFiles);
  return () => tracker.clearIfEpoch(key as K, token);
}

function createBatchFn<K = any>(
  options: BatchDelegateOptions,
  cacheKeyFn: (key: K) => any,
  cacheEnabled: boolean,
): (keys: ReadonlyArray<K>) => PromiseLike<any[]> {
  const argsFromKeys = options.argsFromKeys ?? DEFAULT_ARGS_FROM_KEYS;
  const fieldName = options.fieldName ?? options.info.fieldName;
  const { valuesFromResults, lazyOptionsFn } = options;

  // cache:true — coalesce by cacheKeyFn and AND markers (one batch slot per id).
  // cache:false — FIFO queue of per-load markers (matches maxBatchSize / delayed
  // schedules; never JSON-stringifies keys for tracking).
  let tracker: NoFilesTracker<K>;
  let takeNoFilesForBatch: (keys: ReadonlyArray<K>) => boolean;

  if (cacheEnabled) {
    const noFilesByKeyId = new Map<any, NoFilesEntry>();
    let epoch = 0;
    tracker = {
      record(key, noFiles) {
        const id = cacheKeyFn(key);
        const prev = noFilesByKeyId.get(id);
        const e = ++epoch;
        noFilesByKeyId.set(id, {
          noFiles: prev === undefined ? noFiles : prev.noFiles && noFiles,
          epoch: e,
        });
        return e;
      },
      clearIfEpoch(key, token) {
        const id = cacheKeyFn(key);
        const cur = noFilesByKeyId.get(id);
        if (cur?.epoch === token) {
          noFilesByKeyId.delete(id);
        }
      },
    };
    takeNoFilesForBatch = keys => {
      let noFiles = keys.length > 0;
      for (const key of keys) {
        const id = cacheKeyFn(key);
        if (noFilesByKeyId.get(id)?.noFiles !== true) {
          noFiles = false;
        }
        noFilesByKeyId.delete(id);
      }
      return noFiles;
    };
  } else {
    const pending: PendingMark[] = [];
    tracker = {
      record(_key, noFiles) {
        const entry: PendingMark = { noFiles, taken: false };
        pending.push(entry);
        return entry;
      },
      clearIfEpoch(_key, token) {
        const entry = token as PendingMark | undefined;
        if (entry && !entry.taken) {
          const i = pending.indexOf(entry);
          if (i >= 0) {
            pending.splice(i, 1);
          }
        }
      },
    };
    takeNoFilesForBatch = keys => {
      let noFiles = keys.length > 0;
      for (let i = 0; i < keys.length; i++) {
        const entry = pending.shift();
        if (entry) {
          entry.taken = true;
        }
        if (entry?.noFiles !== true) {
          noFiles = false;
        }
      }
      return noFiles;
    };
  }

  function batchFn(keys: ReadonlyArray<K>) {
    const noFiles = takeNoFilesForBatch(keys);

    return fakePromise()
      .then(() => {
        // Resolve lazy options inside the chain so sync GraphQLErrors stay per-key.
        const resolved = lazyOptionsFn == null ? options : lazyOptionsFn(options, keys);
        // Drop a closed-over first-caller noFiles; the batch AND wins below.
        const { noFiles: _ignoredNoFiles, ...rest } = resolved as typeof resolved & {
          noFiles?: boolean;
        };
        const delegateOptions = {
          returnType: new GraphQLList(getNamedType(options.returnType || options.info.returnType)),
          onLocatedError: (originalError: any) => {
            if (originalError.path == null) {
              return originalError;
            }

            const [pathFieldName, pathNumber, ...restPath] = originalError.path;

            if (pathFieldName !== fieldName) {
              return originalError;
            }
            const pathNumberType = typeof pathNumber;
            if (pathNumberType !== 'number') {
              return originalError;
            }

            return relocatedError(originalError, [fieldName, ...restPath]);
          },
          // Base precedence: argsFromKeys first, then lazy options (args can override).
          args: argsFromKeys(keys),
          ...rest,
          noFiles,
        };
        return delegateToSchema(delegateOptions);
      })
      .then(results => {
        const values =
          valuesFromResults == null
            ? results
            : results instanceof Error
              ? keys.map(() => results)
              : valuesFromResults(results, keys);

        if (!Array.isArray(values)) {
          return keys.map(() => values);
        }

        // DataLoader's batch function must resolve to a dense array whose
        // length matches the keys: its `isArrayLike` check requires
        // `hasOwnProperty(length - 1)`, so a sparse array (e.g. one whose
        // trailing slot was never assigned because the last key had no
        // matching row in the subschema result) makes it throw
        // "did not return a Promise of an Array". Normalise to a dense array
        // of `keys.length`, padding any missing entries with `null`.
        const dense = new Array(keys.length);
        for (let i = 0; i < keys.length; i++) {
          dense[i] = values[i] ?? null;
        }
        return dense;
      })
      .catch(error => keys.map(() => error));
  }

  // Stash tracker on the batchFn so getLoader can register it on the DataLoader.
  (batchFn as any).__noFilesTracker = tracker;
  return batchFn;
}

const getLoadersMap = memoize3(function getLoadersMap<K, V, C>(
  _rootValue: Record<string, any>,
  _context: Record<string, any>,
  _schema: GraphQLSchema | SubschemaConfig<any, any, any, any>,
) {
  return new Map<string, DataLoader<K, V, C>>();
});

const GLOBAL_CONTEXT = {};

const memoizedJsonStringify = memoize1(function jsonStringify(value: any) {
  return JSON.stringify(value);
});

function defaultCacheKeyFn(key: any) {
  if (typeof key === 'object') {
    return memoizedJsonStringify(key);
  }
  return key;
}

export function getLoader<K = any, V = any, C = K>(
  options: BatchDelegateOptions<any>,
): DataLoader<K, V, C> {
  const {
    schema,
    context,
    info,
    fieldName = info.fieldName,
    dataLoaderOptions,
    fieldNodes = info.fieldNodes[0] && getActualFieldNodes(info.fieldNodes[0]),
    selectionSet = fieldNodes?.[0]?.selectionSet,
    returnType = info.returnType,
    argsFromKeys = DEFAULT_ARGS_FROM_KEYS,
    key,
  } = options;
  // we want to use the rootvalue because on streaming results it will be available
  // and will always change for the next value in the iterable. this makes sure
  // that the data loader does not use the same cache for each streaming value
  // but the rootvalue alone is not enough, servers like mercurius share a single
  // rootvalue across all requests so the context has to scope the loaders too
  const loaders = getLoadersMap<K, V, C>(
    info?.rootValue || GLOBAL_CONTEXT,
    context || GLOBAL_CONTEXT,
    schema,
  );

  let cacheKey = fieldName;

  if (returnType) {
    const namedType = getNamedType(returnType);
    cacheKey += '@' + namedType.name;
  }

  if (selectionSet != null) {
    cacheKey += print(selectionSet);
  }

  const fieldNode = fieldNodes?.[0];
  if (fieldNode?.arguments) {
    const args = argsFromKeys([key]);
    cacheKey += fieldNode.arguments
      .filter(arg => arg.name.value in args)
      .map(arg => print(arg))
      .join(',');
  }

  let loader = loaders.get(cacheKey);

  if (loader === undefined) {
    // DataLoader defaults cache to true; only an explicit false disables it.
    const cacheEnabled = dataLoaderOptions?.cache !== false;
    const resolvedCacheKeyFn =
      (dataLoaderOptions?.cacheKeyFn as ((k: K) => any) | undefined) ?? defaultCacheKeyFn;
    const batchFn = createBatchFn<K>(
      options,
      // When caching is off, DataLoader ignores cacheKeyFn — do not force JSON
      // stringify for marker tracking (BigInt / cyclic keys must still load).
      cacheEnabled ? resolvedCacheKeyFn : (k: K) => k,
      cacheEnabled,
    );
    loader = new DataLoader<K, V, C>(batchFn, {
      // Prevents the keys to be passed with the same structure
      cacheKeyFn: defaultCacheKeyFn,
      ...dataLoaderOptions,
    });
    noFilesTrackerByLoader.set(loader, (batchFn as any).__noFilesTracker);
    loaders.set(cacheKey, loader);
  }

  return loader;
}
