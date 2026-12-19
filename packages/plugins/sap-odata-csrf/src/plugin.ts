import type { GatewayPlugin } from '@graphql-hive/gateway';
import { abortReason, raceAbort } from './abort.js';
import { bufferFetchBody } from './buffer.js';
import {
  cancelResponseBody,
  getHeaderCaseInsensitive,
  headerRecord,
  mergeCookieHeader,
  setHeaderCaseInsensitive,
} from './headers.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE']);
const SLASH = 0x2f;
const STANDARD_CSRF_HEADER = 'x-csrf-token';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Linear trailing-slash strip. `/\/+$/` is polynomial on long slash runs. */
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === SLASH) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function stripQueryAndHash(value: string): string {
  const hash = value.indexOf('#');
  const withoutHash = hash === -1 ? value : value.slice(0, hash);
  const query = withoutHash.indexOf('?');
  return query === -1 ? withoutHash : withoutHash.slice(0, query);
}

/** True when `requestUrl` is the SAP root or a path under it. */
function isRequestUnderRoot(requestUrl: string, root: string): boolean {
  try {
    const request = new URL(requestUrl);
    const base = new URL(root);
    if (request.origin !== base.origin) {
      return false;
    }
    const requestPath = stripTrailingSlashes(request.pathname) || '/';
    const rootPath = stripTrailingSlashes(base.pathname) || '/';
    if (rootPath === '/') {
      return true;
    }
    return requestPath === rootPath || requestPath.startsWith(`${rootPath}/`);
  } catch {
    const request = stripTrailingSlashes(stripQueryAndHash(String(requestUrl)));
    const normalizedRoot = stripTrailingSlashes(root);
    return request === normalizedRoot || request.startsWith(`${normalizedRoot}/`);
  }
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** Remote SAP credential traffic must use HTTPS. Loopback HTTP stays allowed. */
function assertSecureCredentialUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`SAP OData CSRF requires an absolute HTTPS URL: ${url}`);
  }
  if (parsed.protocol === 'https:') {
    return;
  }
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) {
    return;
  }
  throw new Error(`SAP OData CSRF requires HTTPS for remote credential traffic: ${url}`);
}

function dropHopByHopBodyHeaders(headers: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'content-length' || lower === 'transfer-encoding') {
      continue;
    }
    next[key] = value;
  }
  return next;
}

function headerEqualsRequired(response: Response, name: string): boolean {
  const value = response.headers.get(name);
  return value != null && /^required$/i.test(value.trim());
}

function usableCsrfToken(value: string | null): string | undefined {
  if (!value || /^(fetch|required)$/i.test(value.trim())) {
    return undefined;
  }
  return value;
}

export type SapODataCsrfOptions = {
  /**
   * SAP service root used for `X-CSRF-Token: Fetch` and as the traffic scope.
   * Mutating requests whose URL is not under this root are left unchanged.
   * Omitting derives the root from each request URL (strips `/$batch`).
   */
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
  return (
    headerEqualsRequired(response, headerName) || headerEqualsRequired(response, 'X-CSRF-Token')
  );
}

/**
 * Hive Gateway `onFetch` plugin for SAP Gateway CSRF.
 * Not part of the OData loader or Connect transport.
 *
 * Hive Gateway `onFetch` sees every upstream fetch. This plugin applies CSRF
 * only to mutating requests whose URL is under the configured or derived SAP
 * root. `endpoint` is both the token Fetch URL and that traffic scope.
 *
 * Caches the token for mutating calls. On 403 with `X-CSRF-Token: Required`
 * (session / token expiry), reuses a different cached token only when the cache
 * changed during that attempt; otherwise fetches a fresh token and retries the
 * upstream request once (body is buffered so the retry can resend).
 *
 * The wrapped fetch re-checks the final URL, method, and headers so a later
 * hook that rewrites them cannot skip CSRF or apply an earlier root.
 *
 * Scope one plugin instance to one SAP service root and one credential context.
 */
export function useSapODataCsrf(opts: SapODataCsrfOptions = {}): GatewayPlugin {
  const headerName = opts.headerName || STANDARD_CSRF_HEADER;
  const configuredEndpoint = opts.endpoint ? stripTrailingSlashes(opts.endpoint) : undefined;
  const tokenFetchTimeoutMs = opts.tokenFetchTimeoutMs ?? 30_000;
  let cached: CsrfEntry | undefined;
  const inflightByRoot = new Map<string, Promise<CsrfEntry>>();

  function csrfHeaderNames(): string[] {
    if (headerName.toLowerCase() === STANDARD_CSRF_HEADER) {
      return [headerName];
    }
    return [headerName, STANDARD_CSRF_HEADER];
  }

  function readCsrfHeader(headers: Record<string, string>): string | undefined {
    return (
      usableCsrfToken(getHeaderCaseInsensitive(headers, headerName) || null) ||
      usableCsrfToken(getHeaderCaseInsensitive(headers, STANDARD_CSRF_HEADER) || null)
    );
  }

  function setCsrfHeaders(headers: Record<string, string>, value: string): Record<string, string> {
    let next = headers;
    for (const name of csrfHeaderNames()) {
      next = setHeaderCaseInsensitive(next, name, value);
    }
    return next;
  }

  function csrfRootFromRequestUrl(requestUrl: string): string {
    if (configuredEndpoint) {
      return configuredEndpoint;
    }
    try {
      const u = new URL(requestUrl);
      u.pathname = u.pathname.replace(/\/\$batch\/?$/i, '');
      u.search = '';
      u.hash = '';
      return stripTrailingSlashes(u.toString());
    } catch {
      return stripTrailingSlashes(String(requestUrl).replace(/\/\$batch\/?$/i, ''));
    }
  }

  function applyCsrfHeaders(
    headers: Record<string, string>,
    entry: CsrfEntry,
  ): Record<string, string> {
    let next = setCsrfHeaders(headers, entry.token);
    if (entry.cookie) {
      const existingCookie = getHeaderCaseInsensitive(next, 'cookie');
      const merged = mergeCookieHeader(existingCookie, entry.cookie);
      if (merged) {
        next = setHeaderCaseInsensitive(next, 'cookie', merged);
      }
    }
    return next;
  }

  function tokenFetchHeaders(
    headers: Record<string, string>,
    sessionCookie?: string,
  ): Record<string, string> {
    let next = dropHopByHopBodyHeaders(headers);
    if (sessionCookie) {
      const existingCookie = getHeaderCaseInsensitive(next, 'cookie');
      const merged = mergeCookieHeader(existingCookie, sessionCookie);
      if (merged) {
        next = setHeaderCaseInsensitive(next, 'cookie', merged);
      }
    }
    return setCsrfHeaders(next, 'Fetch');
  }

  async function ensureToken(
    fetchFn: typeof fetch,
    root: string,
    headers: Record<string, string>,
    force = false,
    staleToken?: string,
    cacheBeforeAttempt?: CsrfEntry,
  ) {
    if (!force && cached?.token && cached.root === root) {
      return cached;
    }
    if (force) {
      if (
        cached?.token &&
        cached.root === root &&
        staleToken &&
        cached !== cacheBeforeAttempt &&
        cached.token !== staleToken
      ) {
        // Cache was replaced during this attempt. Reuse that entry.
        return cached;
      }
    }
    const previousCookie = cached?.root === root ? cached.cookie : undefined;
    if (force) {
      // Invalidate the challenged token, but keep the session cookie so a failed
      // refresh does not drop it from the next acquisition.
      cached =
        cached?.root === root ? { token: '', cookie: cached.cookie, root: cached.root } : undefined;
    }
    let inflight = inflightByRoot.get(root);
    if (!inflight) {
      const pending = (async () => {
        // Token Fetch is not tied to a caller AbortSignal so one waiter's cancel
        // does not abort refresh for other waiters on the same root. Give the
        // shared work its own deadline so abandoned acquisitions clear.
        assertSecureCredentialUrl(root);
        const timeout = AbortSignal.timeout(tokenFetchTimeoutMs);
        const fetchPromise = Promise.resolve(
          fetchFn(root, {
            method: 'GET',
            headers: tokenFetchHeaders(headers, previousCookie),
            signal: timeout,
            redirect: 'manual',
          }),
        );
        // A fetch that ignores abort can resolve after raceAbort already rejected.
        fetchPromise.then(
          late => {
            if (timeout.aborted) {
              cancelResponseBody(late);
            }
          },
          () => undefined,
        );
        const res = await raceAbort(fetchPromise, timeout);
        if (timeout.aborted) {
          cancelResponseBody(res);
          throw abortReason(timeout);
        }
        const token =
          usableCsrfToken(res.headers.get(headerName)) ||
          usableCsrfToken(res.headers.get('X-CSRF-Token'));
        if (!token) {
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
          cookie: mergeCookieHeader(
            previousCookie,
            setCookie.length ? setCookie.join('; ') : undefined,
          ),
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
    onFetch({ fetchFn, setFetchFn }) {
      // Hive / Mesh fetch hooks pass context + info; DOM `fetch` typings do not.
      type HookFetch = (
        input: string,
        init?: RequestInit,
        context?: unknown,
        info?: unknown,
      ) => ReturnType<typeof fetch>;
      const innerFetch = fetchFn as HookFetch;

      // Always wrap. A later hook can change method, URL, or headers, so CSRF
      // decisions use the final request rather than the hook-time values.
      setFetchFn(async (hookRequestUrl, requestOptions, context, info) => {
        const finalUrl = String(hookRequestUrl);
        const finalMethod = (requestOptions?.method || 'GET').toUpperCase();
        if (!MUTATING.has(finalMethod)) {
          return innerFetch(finalUrl, requestOptions, context, info);
        }
        const root = csrfRootFromRequestUrl(finalUrl);
        if (!isRequestUnderRoot(finalUrl, root)) {
          return innerFetch(finalUrl, requestOptions, context, info);
        }
        assertSecureCredentialUrl(finalUrl);
        assertSecureCredentialUrl(root);

        const signal = requestOptions?.signal;
        if (signal?.aborted) {
          throw abortReason(signal);
        }
        const buffered = await bufferFetchBody(requestOptions || {}, signal);
        if (signal?.aborted) {
          throw abortReason(signal);
        }
        const headers = headerRecord(buffered.headers);
        const cacheBeforeAttempt = cached;
        const existing = readCsrfHeader(headers);
        const entry =
          existing && !/^(fetch|required)$/i.test(String(existing))
            ? ({ token: String(existing), root } satisfies CsrfEntry)
            : await raceAbort(ensureToken(innerFetch as typeof fetch, root, headers), signal);

        const withToken = {
          ...buffered,
          headers: applyCsrfHeaders(headers, entry),
          redirect: 'manual' as const,
        };
        const response = await innerFetch(finalUrl, withToken, context, info);
        if (!isSapODataCsrfChallenge(response, headerName)) {
          return response;
        }

        cancelResponseBody(response);

        if (signal?.aborted) {
          throw abortReason(signal);
        }
        // Reuse a different cached token only if the cache changed during this attempt.
        const fresh = await raceAbort(
          ensureToken(
            innerFetch as typeof fetch,
            root,
            headers,
            true,
            entry.token,
            cacheBeforeAttempt,
          ),
          signal,
        );
        return innerFetch(
          finalUrl,
          {
            ...buffered,
            headers: applyCsrfHeaders(headers, fresh),
            redirect: 'manual',
          },
          context,
          info,
        );
      });
    },
  };
}
