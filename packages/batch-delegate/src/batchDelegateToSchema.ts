import { GraphQLError } from 'graphql';
import { pathToArray, relocatedError } from '@graphql-tools/utils';
import { getLoader, trackNoFilesForLoad } from './getLoader.js';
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
  const optedIn = options.noFiles === true;
  const clearNoFiles = Array.isArray(key)
    ? trackNoFilesForLoad(loader, key, optedIn, 'loadMany')
    : trackNoFilesForLoad(loader, key, optedIn, 'load');
  const res = Array.isArray(key) ? loader.loadMany(key) : loader.load(key);
  return res.finally(clearNoFiles).catch(error => {
    if (options.info?.path && error instanceof GraphQLError) {
      return relocatedError(error, pathToArray(options.info.path));
    }
    return error;
  });
}
