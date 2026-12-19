import { wrapFetchWithHooks } from '@graphql-mesh/utils';
import { mergeCookieHeader } from '../src/headers.js';
import { useSapODataCsrf } from '../src/index.js';

const ROOT = 'https://sap.example/sap/opu/odata4/sap/api_product/0001';
const BATCH = `${ROOT}/$batch`;

function csrfFetchPlugin(upstream: typeof fetch) {
  return {
    onFetch({ setFetchFn }: { setFetchFn: (fn: typeof fetch) => void }) {
      setFetchFn(upstream as any);
    },
  };
}

describe('useSapODataCsrf session and roots', () => {
  it('replaces same-named cookies instead of appending duplicates', () => {
    expect(mergeCookieHeader('SAP_SESSIONID=old; other=1', 'SAP_SESSIONID=fresh')).toBe(
      'SAP_SESSIONID=fresh; other=1',
    );
    expect(mergeCookieHeader(undefined, 'SAP_SESSIONID=fresh')).toBe('SAP_SESSIONID=fresh');
    expect(mergeCookieHeader('SAP_SESSIONID=old', 'SAP_SESSIONID=new; sap_sessionid=route')).toBe(
      'SAP_SESSIONID=new; sap_sessionid=route',
    );
  });

  it('on retry, replaces caller session cookie when SAP refreshes the same name', async () => {
    const cookies: string[] = [];
    let attempt = 0;
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        return new Response(null, {
          status: 200,
          headers: {
            'x-csrf-token': 'token-fresh',
            'set-cookie': 'SAP_SESSIONID=fresh; path=/',
          },
        });
      }
      cookies.push(headers.get('cookie') || '');
      attempt += 1;
      if (attempt === 1) {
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

    const res = await fetchFn(BATCH, {
      method: 'POST',
      body: 'x',
      headers: {
        'x-csrf-token': 'token-stale',
        cookie: 'SAP_SESSIONID=old; other=keep',
      },
    });
    expect(res.status).toBe(200);
    // First attempt keeps caller cookies; retry replaces SAP_SESSIONID only.
    expect(cookies[0]).toBe('SAP_SESSIONID=old; other=keep');
    expect(cookies[1]).toBe('SAP_SESSIONID=fresh; other=keep');
    expect(cookies[1]).not.toMatch(/SAP_SESSIONID=old/);
  });
  it('reuses one pending refresh when two challenges race', async () => {
    let fetchCount = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const upstream: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        fetchCount += 1;
        await gate;
        return new Response(null, {
          status: 200,
          headers: { 'x-csrf-token': `token-${fetchCount}` },
        });
      }
      // First mutating response challenges; after gate, token is accepted.
      if (fetchCount === 0) {
        return new Response('csrf', {
          status: 403,
          headers: { 'x-csrf-token': 'Required' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    // Pre-seed cache with a stale token so both requests challenge without an
    // initial Fetch, then race refresh.
    const plugin = useSapODataCsrf();
    const seed: typeof fetch = (async (input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        (init?.method || 'GET').toUpperCase() === 'GET' &&
        headers.get('x-csrf-token') === 'Fetch'
      ) {
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'stale' } });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const seedFetch = wrapFetchWithHooks([csrfFetchPlugin(seed).onFetch, plugin.onFetch as any]);
    expect((await seedFetch(BATCH, { method: 'POST', body: 'seed' })).status).toBe(200);

    const fetchFn = wrapFetchWithHooks([csrfFetchPlugin(upstream).onFetch, plugin.onFetch as any]);
    const p1 = fetchFn(BATCH, { method: 'POST', body: '1' });
    const p2 = fetchFn(BATCH, { method: 'POST', body: '2' });
    await new Promise(resolve => setTimeout(resolve, 20));
    release();
    expect((await p1).status).toBe(200);
    expect((await p2).status).toBe(200);
    expect(fetchCount).toBe(1);
  });

  it('keeps separate in-flight token fetches per SAP root', async () => {
    const rootA = 'https://sap.example/a';
    const rootB = 'https://sap.example/b';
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

  it('merges a partial refresh cookie with the acquired session cookie', async () => {
    const cookies: string[] = [];
    let fetchCount = 0;
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        if (fetchCount === 1) {
          return new Response(null, {
            status: 200,
            headers: {
              'x-csrf-token': 'token-1',
              'set-cookie': 'SAP_SESSIONID=sess; path=/',
            },
          });
        }
        return new Response(null, {
          status: 200,
          headers: {
            'x-csrf-token': 'token-2',
            'set-cookie': 'route=next; path=/',
          },
        });
      }
      cookies.push(headers.get('cookie') || '');
      if (
        headers.get('x-csrf-token') === 'token-2' &&
        (headers.get('cookie') || '').includes('SAP_SESSIONID=sess')
      ) {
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
    expect((await fetchFn(BATCH, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(cookies[0]).toBe('SAP_SESSIONID=sess');
    expect(cookies[1]).toContain('SAP_SESSIONID=sess');
    expect(cookies[1]).toContain('route=next');
  });

  it('keeps case-distinct cookies from a refresh', async () => {
    const cookies: string[] = [];
    let fetchCount = 0;
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        if (fetchCount === 1) {
          return new Response(null, {
            status: 200,
            headers: {
              'x-csrf-token': 'token-1',
              'set-cookie': 'SAP_SESSIONID=old; path=/',
            },
          });
        }
        return new Response(null, {
          status: 200,
          headers: [
            ['x-csrf-token', 'token-2'],
            ['set-cookie', 'SAP_SESSIONID=new; path=/'],
            ['set-cookie', 'sap_sessionid=route; path=/'],
          ],
        });
      }
      cookies.push(headers.get('cookie') || '');
      if (
        headers.get('x-csrf-token') === 'token-2' &&
        (headers.get('cookie') || '').includes('SAP_SESSIONID=new') &&
        (headers.get('cookie') || '').includes('sap_sessionid=route')
      ) {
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
    expect((await fetchFn(BATCH, { method: 'POST', body: 'x' })).status).toBe(200);
    expect(cookies[0]).toBe('SAP_SESSIONID=old');
    expect(cookies[1]).toContain('SAP_SESSIONID=new');
    expect(cookies[1]).toContain('sap_sessionid=route');
    expect(cookies[1]).not.toContain('SAP_SESSIONID=old');
  });

  it('keeps the session cookie after a failed token refresh', async () => {
    const fetchCookies: Array<string | null> = [];
    let fetchCount = 0;
    let failRefresh = true;
    let expired = false;
    const upstream: typeof fetch = (async (_input: any, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && headers.get('x-csrf-token') === 'Fetch') {
        fetchCount += 1;
        fetchCookies.push(headers.get('cookie'));
        if (fetchCount === 1) {
          return new Response(null, {
            status: 200,
            headers: {
              'x-csrf-token': 'token-1',
              'set-cookie': 'SAP_SESSIONID=sess; path=/',
            },
          });
        }
        if (failRefresh) {
          failRefresh = false;
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 200, headers: { 'x-csrf-token': 'token-2' } });
      }
      if (expired || headers.get('x-csrf-token') !== 'token-1') {
        if (headers.get('x-csrf-token') === 'token-2') {
          return new Response('ok', { status: 200 });
        }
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
    expired = true;
    await expect(fetchFn(BATCH, { method: 'POST', body: 'fail' })).rejects.toThrow(
      /did not return/,
    );
    expect((await fetchFn(BATCH, { method: 'POST', body: 'retry' })).status).toBe(200);
    expect(fetchCookies).toEqual([null, 'SAP_SESSIONID=sess', 'SAP_SESSIONID=sess']);
  });
});
