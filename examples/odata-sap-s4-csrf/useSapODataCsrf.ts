import type { GatewayPlugin } from '@graphql-hive/gateway';
import { getHeadersObj } from '@graphql-mesh/utils';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE']);

export type SapODataCsrfOptions = {
  /**
   * Service root used for `X-CSRF-Token: Fetch`.
   * When omitted, derived from the mutating request URL (e.g. strips `/$batch`).
   */
  endpoint?: string;
  /** @default 'x-csrf-token' */
  headerName?: string;
};

/**
 * Hive Gateway `onFetch` plugin: SAP Gateway CSRF handshake before mutating
 * upstream calls (including `POST /$batch`).
 *
 * ```ts
 * import { defineConfig } from '@graphql-hive/gateway';
 * import { useSapODataCsrf } from './useSapODataCsrf.js';
 *
 * export const gatewayConfig = defineConfig({
 *   plugins: () => [
 *     useSapODataCsrf({
 *       endpoint: 'https://…/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001',
 *     }),
 *   ],
 * });
 * ```
 */
export function useSapODataCsrf(opts: SapODataCsrfOptions = {}): GatewayPlugin {
  const headerName = opts.headerName || 'x-csrf-token';
  const configuredEndpoint = opts.endpoint?.replace(/\/+$/, '');
  let cached: { token: string; cookie?: string; root: string } | undefined;
  let inflight: Promise<{ token: string; cookie?: string; root: string }> | undefined;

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

  async function ensureToken(
    fetchFn: typeof fetch,
    root: string,
    headers: Record<string, string>,
    signal?: AbortSignal | null,
  ) {
    if (cached?.token && cached.root === root) {
      return cached;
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
          typeof (res.headers as any).getSetCookie === 'function'
            ? (res.headers as any).getSetCookie().map((c: string) => c.split(';')[0])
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
    onFetch({ url, options, setOptions, fetchFn }) {
      const method = (options.method || 'GET').toUpperCase();
      if (!MUTATING.has(method)) {
        return;
      }
      const headers = getHeadersObj(options.headers || {});
      const existing = headers[headerName] || headers['X-CSRF-Token'];
      if (existing && !/^(fetch|required)$/i.test(String(existing))) {
        return;
      }
      const root = csrfRootFromRequestUrl(String(url));
      return ensureToken(fetchFn as typeof fetch, root, headers, options.signal).then(entry => {
        const next = {
          ...headers,
          [headerName]: entry.token,
        };
        if (entry.cookie) {
          next.cookie = [headers.cookie, entry.cookie].filter(Boolean).join('; ');
        }
        setOptions({
          ...options,
          headers: next,
        });
      });
    },
  };
}
