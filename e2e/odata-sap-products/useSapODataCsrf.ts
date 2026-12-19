import type { GatewayPlugin } from '@graphql-hive/gateway';
import { Response as FetchResponse } from '@whatwg-node/fetch';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE']);

export type SapODataCsrfOptions = {
  /** Service root for `X-CSRF-Token: Fetch`. Omitting derives it (strips `/$batch`). */
  endpoint?: string;
  /** @default 'x-csrf-token' */
  headerName?: string;
  /**
   * Independent deadline for the shared CSRF token Fetch (ms).
   * Caller abort does not cancel that Fetch; this bound clears abandoned work.
   * @default 30000
   */
  tokenFetchTimeoutMs?: number;
};

type CsrfEntry = { token: string; cookie?: string; root: string };

/**
 * SAP Gateway CSRF challenge: HTTP 403 with `X-CSRF-Token: Required`
 * (or the configured header name). Used after session / token expiry.
 */
export function isSapODataCsrfChallenge(response: Response, headerName = 'x-csrf-token'): boolean {
  if (response.status !== 403) {
    return false;
  }
  const value = response.headers.get(headerName) || response.headers.get('X-CSRF-Token') || '';
  return /^required$/i.test(value.trim());
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

/** Reject when `signal` aborts without cancelling `promise` (shared work stays alive). */
export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    // Observe shared work so a later acquisition failure is not unhandled.
    promise.then(undefined, () => undefined);
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function headerRecord(headers?: HeadersInit): Record<string, string> {
  // Normalize Headers / record / tuple forms the same way.
  return Object.fromEntries(new Headers(headers || {}).entries());
}

/** Drop any header whose name matches `name` case-insensitively, then set `name`. */
export function setHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
  value: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  const lower = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) {
      next[key] = val;
    }
  }
  next[name] = value;
  return next;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      return val;
    }
  }
  return undefined;
}

/**
 * Merge Cookie headers by cookie-pair name. Later pairs replace earlier ones
 * with the same name (case-insensitive), so a refreshed SAP session cookie
 * replaces the caller's stale value instead of appending a duplicate.
 */
export function mergeCookieHeader(
  existing: string | undefined,
  fresh: string | undefined,
): string | undefined {
  if (!fresh) {
    return existing;
  }
  if (!existing) {
    return fresh;
  }
  const byName = new Map<string, string>();
  const add = (raw: string) => {
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) {
        continue;
      }
      const eq = trimmed.indexOf('=');
      const name = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim().toLowerCase();
      byName.set(name, trimmed);
    }
  };
  add(existing);
  add(fresh);
  return [...byName.values()].join('; ');
}

function cancelResponseBody(response: Response): void {
  try {
    response.body?.cancel().catch(() => undefined);
  } catch {
    // Best-effort: some runtimes throw if the body is already locked/consumed.
  }
}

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

/**
 * Inline copy-paste pattern for SAP Gateway CSRF (Hive Gateway `onFetch`).
 * Not a published package - keep CSRF out of OData transport.
 *
 * Caches the token for mutating calls. On 403 with `X-CSRF-Token: Required`
 * (session / token expiry), clears the cache, fetches a fresh token, and
 * retries the upstream request once (body is buffered so the retry can resend).
 *
 * Scope one helper instance to one SAP service root and one credential context.
 */
export function useSapODataCsrf(opts: SapODataCsrfOptions = {}): GatewayPlugin {
  const headerName = opts.headerName || 'x-csrf-token';
  const configuredEndpoint = opts.endpoint?.replace(/\/+$/, '');
  const tokenFetchTimeoutMs = opts.tokenFetchTimeoutMs ?? 30_000;
  let cached: CsrfEntry | undefined;
  const inflightByRoot = new Map<string, Promise<CsrfEntry>>();

  function csrfRootFromRequestUrl(requestUrl: string): string {
    if (configuredEndpoint) {
      return configuredEndpoint;
    }
    try {
      const u = new URL(requestUrl);
      u.pathname = u.pathname.replace(/\/\$batch\/?$/i, '');
      u.search = '';
      u.hash = '';
      return u.toString().replace(/\/+$/, '');
    } catch {
      return String(requestUrl)
        .replace(/\/\$batch\/?$/i, '')
        .replace(/\/+$/, '');
    }
  }

  function applyCsrfHeaders(
    headers: Record<string, string>,
    entry: CsrfEntry,
  ): Record<string, string> {
    let next = setHeaderCaseInsensitive(headers, headerName, entry.token);
    if (entry.cookie) {
      const existingCookie = getHeaderCaseInsensitive(next, 'cookie');
      const merged = mergeCookieHeader(existingCookie, entry.cookie);
      if (merged) {
        next = setHeaderCaseInsensitive(next, 'cookie', merged);
      }
    }
    return next;
  }

  async function ensureToken(
    fetchFn: typeof fetch,
    root: string,
    headers: Record<string, string>,
    force = false,
  ) {
    if (!force && cached?.token && cached.root === root) {
      return cached;
    }
    if (force) {
      // Drop the stale cached token but keep a suitable in-flight refresh.
      cached = undefined;
    }
    let inflight = inflightByRoot.get(root);
    if (!inflight) {
      const pending = (async () => {
        // Token Fetch is not tied to a caller AbortSignal so one waiter's cancel
        // does not abort refresh for other waiters on the same root. Give the
        // shared work its own deadline so abandoned acquisitions clear.
        const res = await fetchFn(root, {
          method: 'GET',
          headers: setHeaderCaseInsensitive(headers, headerName, 'Fetch'),
          signal: AbortSignal.timeout(tokenFetchTimeoutMs),
        });
        const token = res.headers.get(headerName) || res.headers.get('X-CSRF-Token');
        if (!token || /^(fetch|required)$/i.test(token)) {
          cancelResponseBody(res);
          throw new Error(`SAP OData CSRF fetch did not return ${headerName} from ${root}`);
        }
        const setCookie =
          typeof (res.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
            ? (res.headers as { getSetCookie: () => string[] })
                .getSetCookie()
                .map(c => c.split(';')[0])
            : [res.headers.get('set-cookie')?.split(';')[0]].filter(Boolean);
        // Headers alone are enough; release the token GET body promptly.
        cancelResponseBody(res);
        cached = {
          token,
          cookie: setCookie.length ? setCookie.join('; ') : undefined,
          root,
        };
        return cached;
      })().finally(() => {
        if (inflightByRoot.get(root) === pending) {
          inflightByRoot.delete(root);
        }
      });
      inflightByRoot.set(root, pending);
      inflight = pending;
    }
    return inflight;
  }

  return {
    onFetch({ url, options, fetchFn, setFetchFn }) {
      const method = (options.method || 'GET').toUpperCase();
      if (!MUTATING.has(method)) {
        return;
      }
      const root = csrfRootFromRequestUrl(String(url));
      // Hive / Mesh fetch hooks pass context + info; DOM `fetch` typings do not.
      type HookFetch = (
        input: string,
        init?: RequestInit,
        context?: unknown,
        info?: unknown,
      ) => ReturnType<typeof fetch>;
      const innerFetch = fetchFn as HookFetch;

      setFetchFn(async (requestUrl, requestOptions, context, info) => {
        const signal = requestOptions?.signal;
        const buffered = await bufferFetchBody(requestOptions || {}, signal);
        const headers = headerRecord(buffered.headers);
        const existing =
          getHeaderCaseInsensitive(headers, headerName) ||
          getHeaderCaseInsensitive(headers, 'X-CSRF-Token');
        const entry =
          existing && !/^(fetch|required)$/i.test(String(existing))
            ? ({ token: String(existing), root } satisfies CsrfEntry)
            : await raceAbort(ensureToken(innerFetch as typeof fetch, root, headers), signal);

        const withToken = {
          ...buffered,
          headers: applyCsrfHeaders(headers, entry),
        };
        const response = await innerFetch(String(requestUrl), withToken, context, info);
        if (!isSapODataCsrfChallenge(response, headerName)) {
          return response;
        }

        cancelResponseBody(response);

        // Session / token expiry: drop cache, fetch a fresh token, retry once.
        const fresh = await raceAbort(
          ensureToken(innerFetch as typeof fetch, root, headers, true),
          signal,
        );
        return innerFetch(
          String(requestUrl),
          {
            ...buffered,
            headers: applyCsrfHeaders(headers, fresh),
          },
          context,
          info,
        );
      });
    },
  };
}
