import { wrapFetchWithHooks } from '@graphql-mesh/utils';
import {
  bufferFetchBody,
  isSapODataCsrfChallenge,
  setHeaderCaseInsensitive,
  useSapODataCsrf,
} from './useSapODataCsrf';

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

  it('replaces CSRF headers case-insensitively (no duplicate keys)', () => {
    const next = setHeaderCaseInsensitive(
      { 'X-CSRF-Token': 'stale', Accept: 'application/json' },
      'x-csrf-token',
      'fresh',
    );
    expect(next).toEqual({ Accept: 'application/json', 'x-csrf-token': 'fresh' });
    expect(new Headers(next).get('x-csrf-token')).toBe('fresh');
  });

  it('preserves generated Content-Type when buffering FormData', async () => {
    const form = new FormData();
    form.append('a', '1');
    const buffered = await bufferFetchBody({ method: 'POST', body: form });
    const headers = new Headers(buffered.headers as HeadersInit);
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data;/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
  });

  it('rejects buffering when the signal is already aborted', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'));
      },
    });
    const signal = AbortSignal.abort();
    await expect(bufferFetchBody({ method: 'POST', body: stream }, signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('keeps separate in-flight token fetches per SAP root', async () => {
    const rootA = 'http://sap.example/a';
    const rootB = 'http://sap.example/b';
    const fetchRoots: string[] = [];
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        fetchRoots.push(url);
        await new Promise(resolve => setTimeout(resolve, 20));
        return new Response(null, {
          status: 200,
          headers: { 'x-csrf-token': `tok-${url.endsWith('/a') ? 'a' : 'b'}` },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const fetchFn = wrapFetchWithHooks([
      csrfFetchPlugin(upstream).onFetch,
      useSapODataCsrf().onFetch as any,
    ]);

    const [ra, rb] = await Promise.all([
      fetchFn(`${rootA}/$batch`, { method: 'POST', body: 'a' }),
      fetchFn(`${rootB}/$batch`, { method: 'POST', body: 'b' }),
    ]);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(fetchRoots.sort()).toEqual([rootA, rootB].sort());
  });
});
