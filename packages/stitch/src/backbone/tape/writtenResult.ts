import type { GraphQLError } from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import { WIRE_ALREADY_PROJECTED } from '../execute/symbols.js';

const decoder = new TextDecoder();

/**
 * Execution result whose Yoga/gateway `stringify` can emit pre-written JSON
 * bytes. Lazy `data` parses the written body once if a consumer needs objects
 * (bench asserts, plugins).
 */
export function createWrittenResult(
  response: Uint8Array,
  errors: readonly GraphQLError[] | undefined,
): ExecutionResult {
  let parsed: ExecutionResult | undefined;
  const materialize = (): ExecutionResult => {
    if (!parsed) {
      parsed = JSON.parse(decoder.decode(response)) as ExecutionResult;
      if (errors?.length) {
        parsed.errors = errors as GraphQLError[];
      }
    }
    return parsed;
  };
  const result: ExecutionResult = {};
  Object.defineProperty(result, 'data', {
    enumerable: true,
    configurable: true,
    get() {
      return materialize().data;
    },
    set(value) {
      materialize().data = value;
    },
  });
  Object.defineProperty(result, 'errors', {
    enumerable: true,
    configurable: true,
    get() {
      return errors?.length ? errors : materialize().errors;
    },
    set(value) {
      (materialize() as { errors?: unknown }).errors = value;
    },
  });
  Object.defineProperty(result, 'extensions', {
    enumerable: true,
    configurable: true,
    get() {
      return materialize().extensions;
    },
    set(value) {
      (materialize() as { extensions?: unknown }).extensions = value;
    },
  });
  Object.defineProperty(result, 'stringify', {
    enumerable: false,
    configurable: true,
    value() {
      if (errors?.length || materialize().extensions) {
        return JSON.stringify(materialize());
      }
      return response;
    },
  });
  Object.defineProperty(result, WIRE_ALREADY_PROJECTED, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return result;
}
