import { Response as FetchResponse } from '@whatwg-node/fetch';
import { abortReason, raceAbort } from './abort.js';
import { getHeaderCaseInsensitive, headerRecord, setHeaderCaseInsensitive } from './headers.js';

function concatChunks(chunks: Uint8Array[]): ArrayBuffer {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

function chunkToUint8Array(value: unknown): Uint8Array {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  throw new TypeError('Unsupported fetch body chunk type');
}

/**
 * Read a stream via its reader so abort can `cancel()` the reader (and the
 * underlying source). `Response.body.cancel()` after `arrayBuffer()` is a no-op
 * once the stream is locked.
 */
async function readStreamToArrayBuffer(
  stream: ReadableStream<Uint8Array | string>,
  signal?: AbortSignal | null,
): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let onAbort: (() => void) | undefined;
  try {
    if (signal?.aborted) {
      // Start cancel without awaiting cleanup so the caller is not blocked.
      reader.cancel(signal.reason).catch(() => undefined);
      throw abortReason(signal);
    }
    if (signal) {
      onAbort = () => {
        reader.cancel(signal.reason).catch(() => undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    for (;;) {
      const read = reader.read();
      if (signal) {
        // Observe the pending read so a later stream error after abort is not unhandled.
        read.then(undefined, () => undefined);
      }
      const { done, value } = signal ? await raceAbort(read, signal) : await read;
      if (signal?.aborted) {
        throw abortReason(signal);
      }
      if (done) {
        break;
      }
      if (value) {
        chunks.push(chunkToUint8Array(value));
      }
    }
    return concatChunks(chunks);
  } finally {
    if (onAbort && signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Buffer a fetch body so a CSRF retry can resend after the first attempt.
 * Honors `signal` (including already-aborted). When serializing FormData /
 * URLSearchParams / Blob, preserves a generated Content-Type if the caller
 * did not set one.
 */
export async function bufferFetchBody<T extends { body?: BodyInit | null; headers?: HeadersInit }>(
  options: T,
  signal?: AbortSignal | null,
): Promise<T> {
  const body = options.body;
  if (
    body == null ||
    typeof body === 'string' ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  ) {
    return options;
  }

  if (signal?.aborted) {
    if (typeof (body as ReadableStream).getReader === 'function') {
      // Start cancel without awaiting cleanup so the caller is not blocked.
      (body as ReadableStream).cancel(signal.reason).catch(() => undefined);
    }
    throw abortReason(signal);
  }

  let generatedType: string | undefined;
  let ab: ArrayBuffer;
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    // Native Blob/File: @whatwg-node/fetch Response cannot wrap a native Blob stream.
    generatedType = body.type || undefined;
    ab = await raceAbort(body.arrayBuffer(), signal);
  } else {
    // Use the same fetch stack Response as Hive Gateway. A mismatched FormData
    // ponyfill passed to the wrong Response ctor can serialize as text/plain.
    const serialized = new FetchResponse(body);
    generatedType = serialized.headers.get('content-type') || undefined;
    const stream = serialized.body;
    ab = stream
      ? await readStreamToArrayBuffer(stream, signal)
      : await raceAbort(serialized.arrayBuffer(), signal);
  }

  const headers = headerRecord(options.headers);
  const hasContentType = getHeaderCaseInsensitive(headers, 'content-type') != null;
  if (!hasContentType && generatedType) {
    return {
      ...options,
      body: ab,
      headers: setHeaderCaseInsensitive(headers, 'content-type', generatedType),
    };
  }
  return { ...options, body: ab };
}
