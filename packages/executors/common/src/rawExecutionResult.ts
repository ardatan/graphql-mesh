import type { GraphQLError } from 'graphql';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';

/**
 * Set to `true` on an execution request to ask the executor for the response body as bytes.
 * An executor that does not support this flag returns a parsed result.
 */
export const rawResponseSymbol = Symbol.for('graphql-tools.rawResponse');

/** Marks `request` in place and returns it. See {@link rawResponseSymbol}. */
export function requestRawResponse<T extends ExecutionRequest>(request: T): T {
  (request as T & { [rawResponseSymbol]?: boolean })[rawResponseSymbol] = true;
  return request;
}

/** Returns whether the request asks for the response body as bytes. */
export function wantsRawResponse(request: ExecutionRequest): boolean {
  return (
    (request as ExecutionRequest & { [rawResponseSymbol]?: boolean })[rawResponseSymbol] === true
  );
}

interface RawResponse {
  bytes: Uint8Array | undefined;
  parsed: ExecutionResult | undefined;
  errorTransforms: ((error: GraphQLError) => void)[];
  parse: (bytes: Uint8Array) => ExecutionResult;
  shared: boolean;
}

const rawResponses = new WeakMap<ExecutionResult, RawResponse>();

/**
 * Wraps a JSON response body in an execution result that parses `data`, `errors`, and `extensions`
 * on first access. Use {@link getRawResponseBytes} to consume the bytes directly, or
 * {@link addRawErrorTransform} to change errors without parsing the body.
 */
export function createRawExecutionResult(
  bytes: Uint8Array,
  parse: (bytes: Uint8Array) => ExecutionResult,
): ExecutionResult {
  const raw: RawResponse = {
    bytes,
    parsed: undefined,
    errorTransforms: [],
    parse,
    shared: false,
  };
  const materialize = () => {
    if (!raw.parsed) {
      const parsed = (raw.parsed = raw.parse(raw.bytes!));
      raw.errorTransforms.forEach(transform => {
        for (const error of parsed.errors ?? []) {
          transform(error);
        }
      });
    }
    return raw.parsed;
  };
  const result: ExecutionResult = {};
  for (const key of ['data', 'errors', 'extensions'] as const) {
    Object.defineProperty(result, key, {
      enumerable: true,
      configurable: true,
      get() {
        const parsed = materialize();
        if (key === 'data') {
          // the reader can mutate data, so the bytes might not match anymore
          raw.bytes = undefined;
        }
        return parsed[key];
      },
      set(value) {
        (materialize() as Record<string, unknown>)[key] = value;
        // A consumer forwarding the entire envelope must see plugin changes too.
        raw.bytes = undefined;
      },
    });
  }
  rawResponses.set(result, raw);
  return result;
}

/**
 * Returns the JSON body of a raw result until its `data` is read or any result field is set. Treat the returned bytes
 * as read-only, since they may be shared with other consumers. Returns `undefined` for other results.
 */
export function getRawResponseBytes(result: ExecutionResult): Uint8Array | undefined {
  return rawResponses.get(result)?.bytes;
}

/**
 * Returns another result over the same bytes, with its own parsed values and the registered error
 * transforms. Returns `undefined` if the result has no bytes to share.
 */
export function cloneRawExecutionResult(result: ExecutionResult): ExecutionResult | undefined {
  const raw = rawResponses.get(result);
  if (!raw?.bytes) {
    return undefined;
  }
  const clone = createRawExecutionResult(raw.bytes, raw.parse);
  const cloned = rawResponses.get(clone)!;
  cloned.errorTransforms = raw.errorTransforms.slice();
  raw.shared = cloned.shared = true;
  return clone;
}

/**
 * Returns whether the result's bytes have been shared by {@link cloneRawExecutionResult}, so
 * consumers can reuse work keyed by the shared bytes.
 */
export function isSharedRawResponse(result: ExecutionResult): boolean {
  return rawResponses.get(result)?.shared ?? false;
}

/**
 * Registers a transform for every error in a raw result. It runs immediately if the errors are
 * already parsed. Returns `false` for a non-raw result, whose errors can be changed directly.
 */
export function addRawErrorTransform(
  result: ExecutionResult,
  transform: (error: GraphQLError) => void,
): boolean {
  const raw = rawResponses.get(result);
  if (!raw) {
    return false;
  }
  // keep transforms for consumers that clone the bytes after the errors are read
  raw.errorTransforms.push(transform);
  if (raw.parsed) {
    for (const error of raw.parsed.errors ?? []) {
      transform(error);
    }
  }
  return true;
}
