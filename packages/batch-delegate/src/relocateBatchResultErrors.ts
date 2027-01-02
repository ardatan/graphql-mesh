import { GraphQLError, type GraphQLResolveInfo } from 'graphql';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  OBJECT_SUBSCHEMA_SYMBOL,
  RECEIVER_SYMBOL,
  UNPATHED_ERRORS_SYMBOL,
} from '@graphql-tools/delegate';
import { pathToArray, relocatedError } from '@graphql-tools/utils';

const EXTERNAL_SYMBOLS = [
  UNPATHED_ERRORS_SYMBOL,
  OBJECT_SUBSCHEMA_SYMBOL,
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  RECEIVER_SYMBOL,
] as const;

/**
 * The shared batch request cannot use one caller's path: each item of a list is
 * loaded with its own `info`. Errors stay relative to the batch field until the
 * caller that loaded this value relocates them.
 */
export function relocateBatchResultErrors(value: any, info: GraphQLResolveInfo | undefined): any {
  if (info?.path == null || !containsError(value)) {
    return value;
  }
  return relocateValue(value, pathToArray(info.path), Array.isArray(value));
}

function containsError(value: unknown): boolean {
  if (value instanceof Error) {
    return true;
  }
  if (value == null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(containsError);
  }
  const unpathed = (value as Record<symbol, unknown>)[UNPATHED_ERRORS_SYMBOL];
  if (Array.isArray(unpathed) && unpathed.length > 0) {
    return true;
  }
  for (const key of Object.keys(value)) {
    if (containsError((value as Record<string, unknown>)[key])) {
      return true;
    }
  }
  return false;
}

function relocateValue(
  value: any,
  gatewayPath: Array<string | number>,
  indexListItems: boolean,
): any {
  if (value instanceof GraphQLError) {
    return relocateError(value, gatewayPath);
  }
  if (value instanceof AggregateError) {
    return new AggregateError(
      value.errors.map(error =>
        error instanceof GraphQLError ? relocateError(error, gatewayPath) : error,
      ),
      value.message,
    );
  }
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      relocateValue(item, indexListItems ? [...gatewayPath, index] : gatewayPath, false),
    );
  }

  let copy: Record<string | symbol, any> | undefined;
  for (const key of Object.keys(value)) {
    const current = value[key];
    const relocated = relocateValue(current, gatewayPath, false);
    if (relocated !== current) {
      copy ??= copyObject(value);
      copy[key] = relocated;
    }
  }

  const unpathed = value[UNPATHED_ERRORS_SYMBOL];
  if (Array.isArray(unpathed) && unpathed.length > 0) {
    copy ??= copyObject(value);
    copy[UNPATHED_ERRORS_SYMBOL] = unpathed.map(error =>
      error instanceof GraphQLError ? relocateError(error, gatewayPath) : error,
    );
  }

  return copy ?? value;
}

function relocateError(error: GraphQLError, gatewayPath: Array<string | number>): GraphQLError {
  // A pathless error belongs to the field that comes back null. Giving it the
  // batch field path hides it from that field, and the error is dropped.
  if (error.path == null || error.path.length === 0) {
    return error;
  }
  return relocatedError(error, gatewayPath.concat(error.path.slice(1)));
}

function copyObject(value: Record<string | symbol, any>): Record<string | symbol, any> {
  const copy: Record<string | symbol, any> = { ...value };
  for (const symbol of EXTERNAL_SYMBOLS) {
    if (symbol in value) {
      copy[symbol] = value[symbol];
    }
  }
  return copy;
}
