import { followIncrementalValue } from '@graphql-tools/delegate';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { getLoader } from './getLoader.js';
import { relocateBatchResultErrors } from './relocateBatchResultErrors.js';
import { type BatchDelegateOptions } from './types.js';

export function batchDelegateToSchema<TContext = any, K = any, V = any, C = K>(
  options: BatchDelegateOptions<TContext, K, V, C>,
): any {
  const key = options.key;
  if (key == null) {
    return null;
  } else if (Array.isArray(key) && !key.length) {
    return [];
  }
  const loader = getLoader(options);
  const loadMany = Array.isArray(key);
  const res = loadMany ? loader.loadMany(key) : loader.load(key);
  return handleMaybePromise(
    () => res,
    value => followIncrementalValue(relocateBatchResultErrors(value, options.info, loadMany)),
    error => relocateBatchResultErrors(error, options.info, false),
  );
}
