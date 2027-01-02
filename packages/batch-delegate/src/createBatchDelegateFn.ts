import type DataLoader from 'dataloader';
import { followIncrementalValue } from '@graphql-tools/delegate';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { getLoader } from './getLoader.js';
import { relocateBatchResultErrors } from './relocateBatchResultErrors.js';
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
    return handleMaybePromise(
      () => loader.load(batchDelegateOptions.key),
      value =>
        followIncrementalValue(relocateBatchResultErrors(value, batchDelegateOptions.info, false)),
      error => {
        throw relocateBatchResultErrors(error, batchDelegateOptions.info, false);
      },
    );
  };
}
