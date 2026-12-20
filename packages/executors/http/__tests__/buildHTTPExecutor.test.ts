import { parse } from 'graphql';
import { DisposableSymbols } from '@whatwg-node/disposablestack';
import { buildHTTPExecutor } from '../src/index.js';

const queryDoc = parse('{ hello }');
const mutationDoc = parse('mutation { doWrite }');

describe('buildHTTPExecutor', () => {
  it('skips the upload scan when request.noFiles is true', async () => {
    const representation = { __typename: 'User', id: '1' };
    Object.defineProperty(representation, 'then', {
      get() {
        throw new Error('the noFiles request was scanned');
      },
    });
    let body: string | undefined;
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      fetch: async (_url, init) => {
        body = String(init?.body);
        return new Response(JSON.stringify({ data: { hello: 'world' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    await executor({
      document: queryDoc,
      variables: { representations: [representation] },
      noFiles: true,
    } as Parameters<typeof executor>[0]);
    expect(JSON.parse(body!).variables.representations).toEqual([{ __typename: 'User', id: '1' }]);
  });

  it('does not enable APQ when apq is false', async () => {
    const fetches: Array<{ body: string }> = [];
    const executor = buildHTTPExecutor({
      apq: false,
      endpoint: 'http://localhost/graphql',
      fetch: async (_url, init) => {
        fetches.push({ body: String(init?.body) });
        return new Response(JSON.stringify({ data: { hello: 'world' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    await executor({ document: queryDoc });
    expect(fetches).toHaveLength(1);
    expect(JSON.parse(fetches[0].body).query).toContain('hello');
    expect(JSON.parse(fetches[0].body).extensions?.persistedQuery).toBeUndefined();
  });

  it('keeps extension headers available for APQ fallback', async () => {
    const authHeaders: string[] = [];
    let call = 0;
    const executor = buildHTTPExecutor({
      apq: true,
      endpoint: 'http://localhost/graphql',
      fetch: async (_url, init) => {
        authHeaders.push(new Headers(init?.headers).get('authorization') || '');
        call++;
        if (call === 1) {
          return new Response(
            JSON.stringify({
              errors: [
                {
                  message: 'PersistedQueryNotFound',
                  extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' },
                },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ data: { hello: 'world' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    await executor({
      document: queryDoc,
      extensions: { headers: { authorization: 'Bearer secret' } },
    });
    expect(authHeaders).toEqual(['Bearer secret', 'Bearer secret']);
  });

  it('sends the initial request when retry is 0', async () => {
    let calls = 0;
    const executor = buildHTTPExecutor({
      retry: 0,
      endpoint: 'http://localhost/graphql',
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify({ data: { hello: 'world' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const result: any = await executor({ document: queryDoc });
    expect(calls).toBe(1);
    expect(result).toEqual({ data: { hello: 'world' } });
  });

  it('does not retry mutations after errors', async () => {
    let calls = 0;
    const executor = buildHTTPExecutor({
      retry: 3,
      endpoint: 'http://localhost/graphql',
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify({ errors: [{ message: 'fail' }] }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    await executor({ document: mutationDoc });
    expect(calls).toBe(1);
  });

  it('does not share inflight responses across different fetch overrides', async () => {
    const fetches: string[] = [];
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      fetch: async () => {
        fetches.push('default');
        await new Promise(r => setTimeout(r, 20));
        return new Response(JSON.stringify({ data: { hello: 'default' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const customFetch = async () => {
      fetches.push('custom');
      await new Promise(r => setTimeout(r, 20));
      return new Response(JSON.stringify({ data: { hello: 'custom' } }), {
        headers: { 'content-type': 'application/json' },
      });
    };
    const [a, b] = await Promise.all([
      executor({ document: queryDoc, context: {} }),
      executor({
        document: queryDoc,
        context: {},
        extensions: { fetch: customFetch },
      }),
    ]);
    expect(fetches.sort()).toEqual(['custom', 'default']);
    expect(a).toEqual({ data: { hello: 'default' } });
    expect(b).toEqual({ data: { hello: 'custom' } });
  });

  it('keeps disposal visible across retry attempts', async () => {
    let calls = 0;
    const executor = buildHTTPExecutor({
      retry: 3,
      endpoint: 'http://localhost/graphql',
      fetch: async (_url, init) => {
        calls++;
        if (calls === 1) {
          (executor as any)[DisposableSymbols.dispose]();
          const signal = init?.signal;
          return new Promise((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }
            signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }
        return new Response(JSON.stringify({ data: { hello: 'should-not' } }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const result: any = await executor({ document: queryDoc });
    expect(calls).toBe(1);
    expect(result.errors?.length).toBeGreaterThan(0);
  });

  it('keeps success-path HTTP details gated behind exposeHTTPDetailsInExtensions', async () => {
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      exposeHTTPDetailsInExtensions: false,
      fetch: async () =>
        new Response(JSON.stringify({ data: { hello: 'world' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const result: any = await executor({ document: queryDoc });
    expect(result).toEqual({ data: { hello: 'world' } });
    expect(result.extensions).toBeUndefined();
  });

  it('always puts request.body on upstream error extensions without the expose flag', async () => {
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      exposeHTTPDetailsInExtensions: false,
      fetch: async () => Promise.reject(new TypeError('fetch failed')),
    });
    const result: any = await executor({ document: queryDoc });
    const extensions = result.errors?.[0]?.extensions as any;
    expect(result.extensions).toBeUndefined();
    expect(extensions?.request?.method).toBe('POST');
    expect(typeof extensions?.request?.body).toBe('string');
    expect(JSON.parse(extensions.request.body).query).toContain('hello');
  });

  it('always puts request.url on upstream error extensions for GET without the expose flag', async () => {
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      useGETForQueries: true,
      exposeHTTPDetailsInExtensions: false,
      fetch: async () => Promise.reject(new TypeError('fetch failed')),
    });
    const result: any = await executor({ document: queryDoc });
    const extensions = result.errors?.[0]?.extensions as any;
    expect(extensions?.request?.method).toBe('GET');
    expect(typeof extensions?.request?.url).toBe('string');
    expect(extensions?.request?.url).toContain('http://localhost/graphql');
  });

  it('dedupes concurrent identical requests across contexts and distinct AbortSignals', async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const fetch = jest.fn(() => response);
    await using executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      deduplicateInflightRequestsPerContext: false,
      fetch,
    });
    const a = new AbortController();
    const b = new AbortController();
    const c = new AbortController();
    const pending = [
      executor({ document: queryDoc, context: { id: 1 }, signal: a.signal }),
      executor({ document: queryDoc, context: { id: 2 }, signal: b.signal }),
      executor({ document: queryDoc, context: { id: 3 }, signal: c.signal }),
    ];
    expect(fetch).toHaveBeenCalledTimes(1);
    finish(
      new Response(JSON.stringify({ data: { hello: 'world' } }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    const results = await Promise.all(pending);
    for (const result of results) {
      expect(result).toEqual({ data: { hello: 'world' } });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('normalizes nullish fetch rejection reasons', async () => {
    const executor = buildHTTPExecutor({
      endpoint: 'http://localhost/graphql',
      fetch: async () => Promise.reject(null),
    });
    const result: any = await executor({ document: queryDoc });
    expect(result.errors?.[0]?.message).toBeTruthy();
  });

  it('gives every consumer of a shared inflight request its own data', async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const fetch = jest.fn(() => response);
    await using executor = buildHTTPExecutor({
      endpoint: 'http://shared-copy-test/graphql',
      fetch,
    });
    const document = parse('{ node { value list } }');
    const pending = [executor({ document }), executor({ document }), executor({ document })];
    const original = { data: { node: { value: 'original', list: [1] } } };
    const body = JSON.stringify(original);
    const parseJSON = JSON.parse;
    jest
      .spyOn(JSON, 'parse')
      .mockImplementation((text, reviver) => (text === body ? original : parseJSON(text, reviver)));
    finish(new Response(body, { headers: { 'content-type': 'application/json' } }));
    const results = await Promise.all(pending);
    for (const result of results) {
      expect(result).toEqual(original);
    }
    const datas = results.map((result: any) => result.data);
    expect(new Set(datas).size).toBe(3);
    // the last consumer can take the parsed result because the others have their own copies
    expect(results[2]).toBe(original);
    datas[2].node.value = 'changed';
    datas[2].node.list.push(2);
    for (const data of datas.slice(0, 2)) {
      expect(data).toEqual({ node: { value: 'original', list: [1] } });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps an own __proto__ key of the response as data in the copies', async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      finish = resolve;
    });
    await using executor = buildHTTPExecutor({
      endpoint: 'http://shared-proto-test/graphql',
      fetch: () => response,
    });
    const document = parse('{ node { value } }');
    const pending = [executor({ document }), executor({ document })];
    finish(
      new Response('{"data":{"node":{"__proto__":{"polluted":true},"value":"original"}}}', {
        headers: { 'content-type': 'application/json' },
      }),
    );
    for (const result of await Promise.all(pending)) {
      const node = (result as any).data.node;
      expect(Object.getPrototypeOf(node)).toBe(Object.prototype);
      expect(Object.hasOwn(node, '__proto__')).toBe(true);
      expect(node.polluted).toBeUndefined();
    }
  });

  it.each(['Accept', 'ACCEPT'])(
    'overrides the default accept header case-insensitively with %s',
    async headerName => {
      await using executor = buildHTTPExecutor({
        headers: { [headerName]: 'application/json' },
        fetch(_url, init) {
          const headers = init?.headers as Record<string, string>;
          const matchingNames = Object.keys(headers).filter(
            name => name.toLowerCase() === 'accept',
          );
          expect(matchingNames).toHaveLength(1);
          expect(new Headers(headers).get('accept')).toBe('application/json');
          return Response.json({ data: { hello: 'world' } });
        },
      });

      const res = await executor({ document: queryDoc });
      expect(res).toEqual({ data: { hello: 'world' } });
    },
  );

  it.each(['GET', 'POST'] as const)(
    'preserves a custom content-type header on %s requests',
    async method => {
      await using executor = buildHTTPExecutor({
        method,
        useContentTypeForGETRequests: true,
        headers: { 'Content-Type': 'application/vnd.api+json' },
        fetch(_url, init) {
          expect(init?.method).toBe(method);
          const headers = init?.headers as Record<string, string>;
          const matchingNames = Object.keys(headers).filter(
            name => name.toLowerCase() === 'content-type',
          );
          expect(matchingNames).toHaveLength(1);
          expect(new Headers(headers).get('content-type')).toBe('application/vnd.api+json');
          return Response.json({ data: { hello: 'world' } });
        },
      });

      const res = await executor({ document: queryDoc });
      expect(res).toEqual({ data: { hello: 'world' } });
    },
  );

  it('merges request extension headers case-insensitively', async () => {
    await using executor = buildHTTPExecutor({
      headers: { Accept: 'application/json' },
      fetch(_url, init) {
        const headers = init?.headers as Record<string, string>;
        expect(Object.keys(headers).filter(name => name.toLowerCase() === 'accept')).toHaveLength(
          1,
        );
        expect(new Headers(headers).get('accept')).toBe('application/graphql');
        return Response.json({ data: { hello: 'world' } });
      },
    });

    const res = await executor({
      document: queryDoc,
      extensions: { headers: { ACCEPT: 'application/graphql' } },
    });
    expect(res).toEqual({ data: { hello: 'world' } });
  });

  it.each(['__PROTO__', '__proto__', '__Proto__'])(
    'preserves a %s header as an own request header',
    async headerName => {
      const optionHeaders: Record<string, string> = {};
      Object.defineProperty(optionHeaders, headerName, {
        value: 'example',
        enumerable: true,
      });
      await using executor = buildHTTPExecutor({
        headers: optionHeaders,
        fetch(_url, init) {
          const headers = init?.headers as Record<string, string>;
          const matchingNames = Object.keys(headers).filter(
            name => name.toLowerCase() === '__proto__',
          );
          expect(matchingNames).toHaveLength(1);
          expect(headers[matchingNames[0]]).toBe('example');
          expect(new Headers(headers).get('__proto__')).toBe('example');
          return Response.json({ data: { hello: 'world' } });
        },
      });

      const res = await executor({ document: queryDoc });
      expect(res).toEqual({ data: { hello: 'world' } });
    },
  );

  it('lets extension headers replace a configured __PROTO__ header', async () => {
    const extensionHeaders: Record<string, string> = {};
    Object.defineProperty(extensionHeaders, '__proto__', {
      value: 'from-extensions',
      enumerable: true,
    });
    await using executor = buildHTTPExecutor({
      headers: { __PROTO__: 'from-options' },
      fetch(_url, init) {
        const headers = init?.headers as Record<string, string>;
        const matchingNames = Object.keys(headers).filter(
          name => name.toLowerCase() === '__proto__',
        );
        expect(matchingNames).toHaveLength(1);
        expect(headers[matchingNames[0]]).toBe('from-extensions');
        expect(new Headers(headers).get('__proto__')).toBe('from-extensions');
        return Response.json({ data: { hello: 'world' } });
      },
    });

    const res = await executor({
      document: queryDoc,
      extensions: { headers: extensionHeaders },
    });
    expect(res).toEqual({ data: { hello: 'world' } });
  });

  it.each([undefined, null])(
    'ignores %s headers returned by the headers factory',
    async headers => {
      await using executor = buildHTTPExecutor({
        headers: () => headers,
        fetch(_url, init) {
          const requestHeaders = new Headers(init?.headers);
          expect(requestHeaders.get('accept')).toContain('application/graphql-response+json');
          expect(requestHeaders.get('content-type')).toBe('application/json');
          return Response.json({ data: { hello: 'world' } });
        },
      });

      const res = await executor({ document: queryDoc });
      expect(res).toEqual({ data: { hello: 'world' } });
    },
  );
});
