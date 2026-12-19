import { wrapFetchWithHooks } from '@graphql-mesh/utils';
import { FormData as WhatwgFormData } from '@whatwg-node/fetch';
import {
  bufferFetchBody,
  isSapODataCsrfChallenge,
  mergeCookieHeader,
  raceAbort,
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
    const buffered = await bufferFetchBody({ method: 'POST', body: form, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data;/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
  });

  it('serializes ponyfill FormData as multipart (not text/plain)', async () => {
    const form = new WhatwgFormData();
    form.append('a', '1');
    // Global FormData !== @whatwg-node/fetch FormData in this runtime.
    expect(form instanceof FormData).toBe(false);
    const buffered = await bufferFetchBody({ method: 'POST', body: form, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data;/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect((buffered.body as unknown as ArrayBuffer).byteLength).toBeGreaterThan(20);
  });

  it('buffers a native Blob body and preserves its type', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const buffered = await bufferFetchBody({ method: 'POST', body: blob, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toBe('text/plain');
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(buffered.body as unknown as ArrayBuffer).toString()).toBe('hello');
  });

  it('encodes URLSearchParams string chunks before concatenation', async () => {
    const params = new URLSearchParams({ a: '1', b: 'x y' });
    const buffered = await bufferFetchBody({ method: 'POST', body: params, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^application\/x-www-form-urlencoded/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(buffered.body as unknown as ArrayBuffer).toString()).toBe('a=1&b=x+y');
  });

  it('replaces same-named cookies instead of appending duplicates', () => {
    expect(mergeCookieHeader('SAP_SESSIONID=old; other=1', 'SAP_SESSIONID=fresh')).toBe(
      'SAP_SESSIONID=fresh; other=1',
    );
    expect(mergeCookieHeader(undefined, 'SAP_SESSIONID=fresh')).toBe('SAP_SESSIONID=fresh');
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

  it('rejects buffering when the signal is already aborted', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'));
      },
      cancel() {
        canceled = true;
      },
    });
    const signal = AbortSignal.abort();
    await expect(bufferFetchBody({ method: 'POST', body: stream }, signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    expect(canceled).toBe(true);
  });

  it('raceAbort observes shared rejection when the signal is already aborted', async () => {
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectShared!: (err: Error) => void;
      const shared = new Promise<string>((_resolve, reject) => {
        rejectShared = reject;
      });
      const signal = AbortSignal.abort();
      await expect(raceAbort(shared, signal)).rejects.toMatchObject({ name: 'AbortError' });
      rejectShared(new Error('token fetch failed'));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('cancels the underlying stream when abort fires during buffering', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start() {
        // Never enqueue/close: stay pending until cancel.
      },
      cancel() {
        canceled = true;
      },
    });
    const ac = new AbortController();
    const pending = bufferFetchBody({ method: 'POST', body: stream }, ac.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceled).toBe(true);
  });

  it('rejects abort without waiting for pending adapted-stream cleanup', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start() {
        // Never enqueue/close: stay pending until cancel.
      },
      cancel() {
        canceled = true;
        return new Promise(() => {
          // Pending cleanup must not block abort rejection.
        });
      },
    });
    const ac = new AbortController();
    const pending = bufferFetchBody({ method: 'POST', body: stream }, ac.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    ac.abort();
    await expect(
      Promise.race([
        pending,
        new Promise((_, reject) => setTimeout(() => reject(new Error('abort hung')), 100)),
      ]),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceled).toBe(true);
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

  it('raceAbort rejects the waiter without cancelling shared work', async () => {
    let settled = false;
    const shared = new Promise<string>(resolve => {
      setTimeout(() => {
        settled = true;
        resolve('done');
      }, 40);
    });
    const ac = new AbortController();
    const waiter = raceAbort(shared, ac.signal);
    ac.abort();
    await expect(waiter).rejects.toMatchObject({ name: 'AbortError' });
    await expect(shared).resolves.toBe('done');
    expect(settled).toBe(true);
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
