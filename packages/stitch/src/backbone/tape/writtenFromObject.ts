import type { ExecutionResult } from '@graphql-tools/utils';
import { WIRE_ALREADY_PROJECTED } from '../execute/symbols.js';
import { createWrittenResult } from './writtenResult.js';

const encoder = new TextEncoder();

/**
 * Idea C: wrap an already-projected object result so `stringify` returns bytes
 * without a second JSON.encode of `data` when there are no errors/extensions.
 */
export function maybeAttachWrittenStringify(result: ExecutionResult): ExecutionResult {
  if (result == null || typeof result !== 'object') {
    return result;
  }
  if (result.errors?.length || result.extensions != null) {
    return result;
  }
  if (typeof (result as { stringify?: unknown }).stringify === 'function') {
    return result;
  }
  const data = result.data;
  if (data === undefined) {
    return result;
  }
  const json = JSON.stringify({ data });
  const written = createWrittenResult(encoder.encode(json), undefined);
  // Preserve already-projected marker if present.
  if ((result as any)[WIRE_ALREADY_PROJECTED] === true) {
    Object.defineProperty(written, WIRE_ALREADY_PROJECTED, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return written;
}
