import { wrapFetchWithPlugins } from '@graphql-mesh/runtime';
import { Request, Response } from '@whatwg-node/fetch';
import { useSapODataCsrf } from '../src/index.js';

describe('useSapODataCsrf', () => {
  it('skips GET', async () => {
    const seen: string[] = [];
    const wrappedFetch = wrapFetchWithPlugins<any>([
      {
        onFetch({ setFetchFn }) {
          setFetchFn(async (url, opts) => {
            seen.push(`${opts?.method || 'GET'} ${url}`);
            return Response.json({ ok: true });
          });
        },
      },
      useSapODataCsrf({ endpoint: 'http://odata.test/service' }),
    ]);
    await wrappedFetch('http://odata.test/service/Product', { method: 'GET' }, {});
    expect(seen).toEqual(['GET http://odata.test/service/Product']);
  });

  it('fetches CSRF token + cookie before POST /$batch', async () => {
    const seen: Array<{ url: string; method?: string; headers: Headers }> = [];
    const wrappedFetch = wrapFetchWithPlugins<any>([
      // Install mock fetch before CSRF so `fetchFn` is defined when CSRF runs.
      {
        onFetch({ setFetchFn }) {
          setFetchFn(async (url, opts) => {
            const req = new Request(url, opts as RequestInit);
            seen.push({ url: String(url), method: opts?.method, headers: req.headers });
            if (req.headers.get('x-csrf-token') === 'Fetch') {
              return new Response(null, {
                status: 200,
                headers: {
                  'x-csrf-token': 'tok-1',
                  'set-cookie': 'SAP_SESSIONID=abc; Path=/',
                },
              });
            }
            if (String(url).includes('/$batch')) {
              expect(req.headers.get('x-csrf-token')).toBe('tok-1');
              expect(req.headers.get('cookie')).toContain('SAP_SESSIONID=abc');
              return new Response('--b--', {
                status: 200,
                headers: { 'content-type': 'multipart/mixed;boundary=b' },
              });
            }
            return Response.json({ ok: true });
          });
        },
      },
      useSapODataCsrf(),
    ]);

    const res = await wrappedFetch(
      'http://odata.test/sap/opu/odata4/api/0001/$batch',
      { method: 'POST', body: '--batch--', headers: { 'content-type': 'multipart/mixed' } },
      {},
    );
    expect(res.status).toBe(200);
    expect(seen[0].url).toBe('http://odata.test/sap/opu/odata4/api/0001');
    expect(seen[0].headers.get('x-csrf-token')).toBe('Fetch');
    expect(seen[1].url).toContain('/$batch');
  });
});
