import type { GraphQLError } from 'graphql';
import { getRawResponseBytes, isSharedRawResponse } from '@graphql-tools/executor-common';
import type { ExecutionResult } from '@graphql-tools/utils';
import { K_OBJ, quotedKey, ResponseTape, textEncoder } from './responseTape.js';

const DATA_KEY = quotedKey('data');
const ERRORS_KEY = quotedKey('errors');

/**
 * Adds a subgraph result to the tape: raw response bytes when present, otherwise
 * JSON of `result.data`. Returns the tape index of the data object, or -1.
 */
export function addSubgraphResult(
  tape: ResponseTape,
  result: ExecutionResult,
): { data: number; errors: readonly GraphQLError[] | undefined } {
  const bytes = getRawResponseBytes(result);
  if (bytes) {
    const top = tape.add(bytes, isSharedRawResponse(result));
    if (top !== -1 && tape.kind(top) === K_OBJ) {
      const data = tape.member(top, DATA_KEY);
      if (data !== -1 && tape.kind(data) === K_OBJ) {
        const errors = tape.member(top, ERRORS_KEY);
        return {
          data,
          errors: errors !== -1 && !tape.isNull(errors) ? result.errors : undefined,
        };
      }
    }
  }
  const data = result.data;
  return {
    data:
      data != null && typeof data === 'object'
        ? tape.add(textEncoder.encode(JSON.stringify(data)))
        : -1,
    errors: result.errors,
  };
}
