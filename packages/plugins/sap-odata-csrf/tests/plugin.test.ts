import { wrapFetchWithHooks } from '@graphql-mesh/utils';
import { useSapODataCsrf } from '../src/index.js';
import { isSapODataCsrfChallenge } from '../src/plugin.js';

const ROOT = 'http://sap.example/sap/opu/odata4/sap/api_product/0001';
const BATCH = `${ROOT}/$batch`;

function csrfFetchPlugin(upstream: typeof fetch) {
  return {
    onFetch({ setFetchFn }: { setFetchFn: (fn: typeof fetch) => void }) {
      setFetchFn(upstream as any);
    },
  };
}

describe('useSapODataCsrf', () => {
  it('detects SAP CSRF challenges (403 + Required)', () => {
    expect(
      isSapODataCsrfChallenge(
        new Response('no', { status: 403, headers: { 'x-csrf-token': 'Required' } }),
      ),
    ).toBe(true);
    expect(
      isSapODataCsrfChallenge(
        new Response('no', { status: 403, headers: { 'X-CSRF-Token': 'required' } }),
      ),
    ).toBe(true);
    expect(
      isSapODataCsrfChallenge(
        new Response('no', { status: 403, headers: { 'x-csrf-token': 'Fetch' } }),
      ),
    ).toBe(false);
    expect(
      isSapODataCsrfChallenge(
        new Response('no', { status: 401, headers: { 'x-csrf-token': 'Required' } }),
      ),
    ).toBe(false);
  });

  it('fetches a CSRF token once and attaches it to mutating requests', async () => {
    const calls: Array<{ url: string; token?: string | null }> = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, token: headers.get('x-csrf-token') });
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        return new Response(null, {
          status: 200,
          headers: {
            'x-csrf-token': 'token-1',
            'set-cookie': 'SAP_SESSIONID=abc; path=/',
          },
        });
      }
      if (headers.get('x-csrf-token') === 'token-1') {
        return new Response('ok', { status: 200 });
      }
      return new Response('csrf', {
        status: 403,
        headers: { 'x-csrf-token': 'Required' },
      });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    const res1 = await fetchFn(BATCH, { method: 'POST', body: 'batch-a' });
    const res2 = await fetchFn(BATCH, { method: 'POST', body: 'batch-b' });
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(calls.filter(c => c.token === 'Fetch')).toHaveLength(1);
    expect(calls.filter(c => c.url === BATCH && c.token === 'token-1')).toHaveLength(2);
  });

  it('reproduces session-expiry failure without refresh (stale cached token)', async () => {
    const valid = new Set(['token-1']);
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        const token = `token-${valid.size + 1}`;
        valid.add(token);
        return new Response(null, { status: 200, headers: { 'x-csrf-token': token } });
      }
      const token = headers.get('x-csrf-token') || '';
      if (!valid.has(token)) {
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    // Cache forever, no onFetchDone retry (pre-fix behaviour).
    let cached: string | undefined;
    const stalePlugin = {
      onFetch({ url, options, setOptions, fetchFn }: any) {
        const method = (options.method || 'GET').toUpperCase();
        if (method !== 'POST') return;
        return (async () => {
          if (!cached) {
            const res = await fetchFn(ROOT, {
              method: 'GET',
              headers: { 'x-csrf-token': 'Fetch' },
            });
            cached = res.headers.get('x-csrf-token')!;
          }
          setOptions({
            ...options,
            headers: { ...options.headers, 'x-csrf-token': cached },
          });
        })();
      },
    };

    const fetchFn = wrapFetchWithHooks([csrfFetchPlugin(upstream).onFetch, stalePlugin.onFetch]);

    expect((await fetchFn(BATCH, { method: 'POST', body: '1' })).status).toBe(200);
    valid.clear(); // session expiry: server drops CSRF tokens
    expect((await fetchFn(BATCH, { method: 'POST', body: '2' })).status).toBe(403);
  });

  it('on 403 Required, fetches a fresh token and retries once', async () => {
    const valid = new Set<string>();
    let nextToken = 0;
    const mutatingAttempts: string[] = [];

    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        nextToken += 1;
        const token = `token-${nextToken}`;
        valid.add(token);
        return new Response(null, {
          status: 200,
          headers: {
            'x-csrf-token': token,
            'set-cookie': `SAP_SESSIONID=${token}; path=/`,
          },
        });
      }
      if (url.includes('/$batch')) {
        const token = headers.get('x-csrf-token') || '';
        mutatingAttempts.push(token);
        if (!valid.has(token)) {
          return new Response('csrf', {
            status: 403,
            headers: { 'x-csrf-token': 'Required' },
          });
        }
        return new Response('ok', { status: 200 });
      }
      return new Response('miss', { status: 404 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    expect((await fetchFn(BATCH, { method: 'POST', body: '1' })).status).toBe(200);
    expect(mutatingAttempts).toEqual(['token-1']);

    valid.clear(); // session expiry
    const afterExpiry = await fetchFn(BATCH, { method: 'POST', body: '2' });
    expect(afterExpiry.status).toBe(200);
    expect(await afterExpiry.text()).toBe('ok');
    // First attempt with stale token-1 → 403, then retry with token-2
    expect(mutatingAttempts).toEqual(['token-1', 'token-1', 'token-2']);
    expect(nextToken).toBe(2);
  });

  it('retries only once when the challenge persists', async () => {
    let fetchCount = 0;
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        return new Response(null, {
          status: 200,
          headers: { 'x-csrf-token': `token-${fetchCount}` },
        });
      }
      return new Response('csrf', {
        status: 403,
        headers: { 'x-csrf-token': 'Required' },
      });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    const res = await fetchFn(BATCH, { method: 'POST', body: 'x' });
    expect(res.status).toBe(403);
    // Initial Fetch + one refresh Fetch after 403 (no further loops)
    expect(fetchCount).toBe(2);
  });
  it('normalizes tuple HeadersInit before CSRF header writes', async () => {
    const calls: Array<Record<string, string>> = [];
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      calls.push(Object.fromEntries(new Headers(init?.headers).entries()));
      if ((init?.method || 'GET').toUpperCase() === 'GET') {
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-1' } });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    await fetchFn(BATCH, {
      method: 'POST',
      body: 'x',
      headers: [
        ['Authorization', 'Bearer secret'],
        ['Accept', 'application/json'],
      ] as unknown as Record<string, string>,
    });
    const mutating = calls.find(h => h['x-csrf-token'] === 'token-1');
    expect(mutating).toMatchObject({
      authorization: 'Bearer secret',
      accept: 'application/json',
      'x-csrf-token': 'token-1',
    });
    expect(mutating?.['0']).toBeUndefined();
  });

  it('strips trailing slashes on the configured endpoint and request URL', async () => {
    const fetchRoots: string[] = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        fetchRoots.push(String(input));
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-1' } });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const configured = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ endpoint: `${ROOT}///` }).onFetch as any,
    ]);
    expect((await configured(BATCH, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(fetchRoots).toEqual([ROOT]);

    fetchRoots.length = 0;
    const derived = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);
    expect((await derived(`${ROOT}///$batch`, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(fetchRoots).toEqual([ROOT]);
  });

  it('strips trailing slashes on a non-URL request string in linear time', async () => {
    const fetchRoots: string[] = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        fetchRoots.push(String(input));
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-1' } });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);
    const slashes = '/'.repeat(20_000);
    const started = Date.now();
    expect((await fetchFn(`not-a-url${slashes}$batch`, { method: 'POST', body: 'x' })).status).toBe(
      200,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(fetchRoots).toEqual(['not-a-url']);
  });

  it('skips mutating requests whose URL is not under the configured SAP root', async () => {
    const calls: Array<{ url: string; token?: string | null; cookie?: string | null }> = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        token: headers.get('x-csrf-token'),
        cookie: headers.get('cookie'),
      });
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        return new Response(null, {
          status: 200,
          headers: {
            'x-csrf-token': 'token-1',
            'set-cookie': 'SAP_SESSIONID=sap; path=/',
          },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ endpoint: ROOT }).onFetch as any,
    ]);

    const other = await fetchFn('http://other.example/write', {
      method: 'POST',
      body: 'x',
      headers: {
        authorization: 'Bearer other',
        cookie: 'other=1',
      },
    });
    expect(other.status).toBe(200);
    expect(calls).toEqual([{ url: 'http://other.example/write', token: null, cookie: 'other=1' }]);
    expect(calls.some(c => c.url === ROOT)).toBe(false);

    expect((await fetchFn(BATCH, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(calls.some(c => c.url === ROOT && c.token === 'Fetch')).toBe(true);
    expect(calls.some(c => c.url === BATCH && c.token === 'token-1')).toBe(true);
  });

  it('does not evict a newer cached token when a late challenge arrives', async () => {
    const valid = new Set<string>();
    let nextToken = 0;
    let fetchCount = 0;
    let mutatingCount = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });

    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        nextToken += 1;
        const token = `token-${nextToken}`;
        valid.clear();
        valid.add(token);
        return new Response(null, { status: 200, headers: { 'x-csrf-token': token } });
      }
      mutatingCount += 1;
      if (mutatingCount === 1) {
        await firstGate;
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      const token = headers.get('x-csrf-token') || '';
      if (!valid.has(token)) {
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    const first = fetchFn(BATCH, { method: 'POST', body: '1' });
    while (mutatingCount < 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    valid.clear();
    expect((await fetchFn(BATCH, { method: 'POST', body: '2' })).status).toBe(200);
    expect(fetchCount).toBe(2);
    releaseFirst();
    expect((await first).status).toBe(200);
    expect(fetchCount).toBe(2);
  });

  it('writes a custom CSRF header and the standard X-CSRF-Token together', async () => {
    const mutating: Array<Record<string, string | null>> = [];
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET') {
        expect(headers.get('x-custom-csrf')).toBe('Fetch');
        expect(headers.get('x-csrf-token')).toBe('Fetch');
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-fresh' } });
      }
      mutating.push({
        custom: headers.get('x-custom-csrf'),
        standard: headers.get('x-csrf-token'),
      });
      if (headers.get('x-csrf-token') !== 'token-fresh') {
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ headerName: 'x-custom-csrf' }).onFetch as any,
    ]);

    const res = await fetchFn(BATCH, {
      method: 'POST',
      body: 'x',
      headers: { 'x-csrf-token': 'token-stale' },
    });
    expect(res.status).toBe(200);
    expect(mutating[0]).toEqual({ custom: 'token-stale', standard: 'token-stale' });
    expect(mutating.at(-1)).toEqual({ custom: 'token-fresh', standard: 'token-fresh' });
  });

  it('covers every path on the origin when the SAP root path is /', async () => {
    const origin = 'http://sap.example';
    const originBatch = `${origin}/$batch`;
    const fetchRoots: string[] = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        fetchRoots.push(String(input));
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-1' } });
      }
      if (headers.get('x-csrf-token') === 'token-1') {
        return new Response('ok', { status: 200 });
      }
      return new Response('csrf', {
        status: 403,
        headers: { 'x-csrf-token': 'Required' },
      });
    }) as typeof fetch;

    const configured = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ endpoint: `${origin}/` }).onFetch as any,
    ]);
    expect((await configured(originBatch, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(fetchRoots).toEqual([origin]);

    fetchRoots.length = 0;
    const derived = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);
    expect((await derived(originBatch, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(fetchRoots).toEqual([origin]);
  });

  it('fetches a fresh token when an explicit stale token challenges an unchanged cache', async () => {
    const valid = new Set<string>();
    let nextToken = 0;
    let fetchCount = 0;
    const mutatingAttempts: string[] = [];
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        nextToken += 1;
        const token = `token-${nextToken}`;
        valid.clear();
        valid.add(token);
        return new Response(null, { status: 200, headers: { 'x-csrf-token': token } });
      }
      const token = headers.get('x-csrf-token') || '';
      mutatingAttempts.push(token);
      if (!valid.has(token)) {
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    expect((await fetchFn(BATCH, { method: 'POST', body: 'seed' })).status).toBe(200);
    expect(fetchCount).toBe(1);
    valid.clear(); // cached token-1 is now expired, cache entry itself is unchanged

    const res = await fetchFn(BATCH, {
      method: 'POST',
      body: 'retry',
      headers: { 'x-csrf-token': 'token-0' },
    });
    expect(res.status).toBe(200);
    expect(mutatingAttempts).toEqual(['token-1', 'token-0', 'token-2']);
    expect(fetchCount).toBe(2);
  });

  it('re-checks the final URL after a later hook rewrites it', async () => {
    const calls: Array<{ url: string; token?: string | null; authorization?: string | null }> = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        token: headers.get('x-csrf-token'),
        authorization: headers.get('authorization'),
      });
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-1' } });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const rewriteTo = (nextUrl: string, authorization?: string) => ({
      onFetch({
        setURL,
        options,
        setOptions,
      }: {
        setURL: (url: string) => void;
        options: RequestInit;
        setOptions: (options: RequestInit) => void;
      }) {
        setURL(nextUrl);
        if (authorization) {
          setOptions({
            ...options,
            headers: { ...(options.headers as Record<string, string>), authorization },
          });
        }
      },
    });

    const away = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ endpoint: ROOT }).onFetch as any,
      rewriteTo('http://other.example/write').onFetch as any,
    ]);
    expect((await away(BATCH, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(calls).toEqual([
      { url: 'http://other.example/write', token: null, authorization: null },
    ]);

    calls.length = 0;
    const ontoSap = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf({ endpoint: ROOT }).onFetch as any,
      rewriteTo(BATCH, 'Bearer sap').onFetch as any,
    ]);
    expect(
      (await ontoSap('http://other.example/write', { method: 'POST', body: 'x' })).status,
    ).toBe(200);
    expect(calls.some(c => c.url === ROOT && c.token === 'Fetch')).toBe(true);
    expect(calls.some(c => c.url === ROOT && c.authorization === 'Bearer sap')).toBe(true);
    expect(
      calls.some(c => c.url === BATCH && c.token === 'token-1' && c.authorization === 'Bearer sap'),
    ).toBe(true);
  });
});
