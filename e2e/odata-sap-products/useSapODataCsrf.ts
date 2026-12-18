import type { GatewayPlugin } from '@graphql-hive/gateway';
import { getHeadersObj } from '@graphql-mesh/utils';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE']);

export type SapODataCsrfOptions = {
  /** Service root for `X-CSRF-Token: Fetch`. Omitting derives it (strips `/$batch`). */
  endpoint?: string;
  /** @default 'x-csrf-token' */
  headerName?: string;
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

/** Buffer a fetch body so a CSRF retry can resend after the first attempt. */
export async function bufferFetchBody<T extends { body?: BodyInit | null }>(
  options: T,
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
  const ab = await new Response(body).arrayBuffer();
  return { ...options, body: ab };
}

/**
 * Inline copy-paste pattern for SAP Gateway CSRF (Hive Gateway `onFetch`).
 * Not a published package - keep CSRF out of OData transport.
 *
 * Caches the token for mutating calls. On 403 with `X-CSRF-Token: Required`
 * (session / token expiry), clears the cache, fetches a fresh token, and
 * retries the upstream request once (body is buffered so the retry can resend).
 */
export function useSapODataCsrf(opts: SapODataCsrfOptions = {}): GatewayPlugin {
  const headerName = opts.headerName || 'x-csrf-token';
  const configuredEndpoint = opts.endpoint?.replace(/\/+$/, '');
  let cached: CsrfEntry | undefined;
  let inflight: Promise<CsrfEntry> | undefined;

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
    const next = {
      ...headers,
      [headerName]: entry.token,
    };
    if (entry.cookie) {
      next.cookie = [headers.cookie, entry.cookie].filter(Boolean).join('; ');
    }
    return next;
  }

  async function ensureToken(
    fetchFn: typeof fetch,
    root: string,
    headers: Record<string, string>,
    signal?: AbortSignal | null,
    force = false,
  ) {
    if (!force && cached?.token && cached.root === root) {
      return cached;
    }
    if (force) {
      cached = undefined;
    }
    if (!inflight) {
      inflight = (async () => {
        const res = await fetchFn(root, {
          method: 'GET',
          headers: {
            ...headers,
            [headerName]: 'Fetch',
          },
          signal: signal || undefined,
        });
        const token = res.headers.get(headerName) || res.headers.get('X-CSRF-Token');
        if (!token || /^(fetch|required)$/i.test(token)) {
          throw new Error(`SAP OData CSRF fetch did not return ${headerName} from ${root}`);
        }
        const setCookie =
          typeof (res.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
            ? (res.headers as { getSetCookie: () => string[] })
                .getSetCookie()
                .map(c => c.split(';')[0])
            : [res.headers.get('set-cookie')?.split(';')[0]].filter(Boolean);
        cached = {
          token,
          cookie: setCookie.length ? setCookie.join('; ') : undefined,
          root,
        };
        return cached;
      })().finally(() => {
        inflight = undefined;
      });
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
        const buffered = await bufferFetchBody(requestOptions || {});
        const headers = getHeadersObj(buffered.headers || {});
        const existing = headers[headerName] || headers['X-CSRF-Token'];
        const entry =
          existing && !/^(fetch|required)$/i.test(String(existing))
            ? ({ token: String(existing), root } satisfies CsrfEntry)
            : await ensureToken(innerFetch as typeof fetch, root, headers, buffered.signal);

        const withToken = {
          ...buffered,
          headers: applyCsrfHeaders(headers, entry),
        };
        const response = await innerFetch(String(requestUrl), withToken, context, info);
        if (!isSapODataCsrfChallenge(response, headerName)) {
          return response;
        }

        // Session / token expiry: drop cache, fetch a fresh token, retry once.
        const fresh = await ensureToken(
          innerFetch as typeof fetch,
          root,
          headers,
          buffered.signal,
          true,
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
