import type DataLoader from 'dataloader';
import { getLoader, trackNoFilesForLoad } from './getLoader.js';
import {
  type BatchDelegateFn,
  type BatchDelegateOptionsFn,
  type CreateBatchDelegateFnOptions,
} from './types.js';

export function createBatchDelegateFn<K = any, V = any, C = K>(
  optionsOrArgsFromKeys:
    CreateBatchDelegateFnOptions | ((keys: ReadonlyArray<K>) => Record<string, any>),
  lazyOptionsFn?: BatchDelegateOptionsFn,
  dataLoaderOptions?: DataLoader.Options<K, V, C>,
  valuesFromResults?: (results: any, keys: ReadonlyArray<K>) => Array<V>,
): BatchDelegateFn<K> {
  return typeof optionsOrArgsFromKeys === 'function'
    ? createBatchDelegateFnImpl({
        argsFromKeys: optionsOrArgsFromKeys,
        lazyOptionsFn,
        dataLoaderOptions,
        valuesFromResults,
      })
    : createBatchDelegateFnImpl(optionsOrArgsFromKeys);
}

function createBatchDelegateFnImpl<K = any>(
  options: CreateBatchDelegateFnOptions,
): BatchDelegateFn<K> {
  return batchDelegateOptions => {
    const loader = getLoader({
      ...options,
      ...batchDelegateOptions,
    });
    // Always `load` the key as submitted (an array is one tuple key, not loadMany).
    const clearNoFiles = trackNoFilesForLoad(
      loader,
      batchDelegateOptions.key,
      batchDelegateOptions.noFiles === true,
      'load',
    );
    return loader.load(batchDelegateOptions.key).finally(clearNoFiles);
  };
}
