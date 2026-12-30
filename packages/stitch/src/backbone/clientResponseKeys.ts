import type { GraphQLError } from 'graphql';
import { relocatedError } from '@graphql-tools/utils';

/**
 * Internal response name -> response name in the client operation, for client
 * fields that Stitching fetches and stores under a name of its own.
 */
export type ClientResponseKeys = ReadonlyMap<string, string>;

/** Same path with the names the client used. Returns the input when none differ. */
export function toClientPath<T extends string | number>(
  path: readonly T[],
  keys: ClientResponseKeys | undefined,
): readonly (T | string)[] {
  if (keys == null || !path.some(segment => keys.has(segment as string))) {
    return path;
  }
  return path.map(segment => keys.get(segment as string) ?? segment);
}

/** Errors whose paths use the names the client used. */
export function withClientErrorPaths(
  errors: readonly Error[],
  keys: ClientResponseKeys | undefined,
): readonly Error[] {
  if (keys == null) {
    return errors;
  }
  return errors.map(error => {
    const { path } = error as GraphQLError;
    const clientPath = path && toClientPath(path, keys);
    return clientPath === path
      ? error
      : relocatedError(error as GraphQLError, clientPath as (string | number)[]);
  });
}
