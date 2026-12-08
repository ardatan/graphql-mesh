import { buildSchema, parse } from 'graphql';
import httpTransport from '../src/index.js';

describe('http transport dedupe', () => {
  it('dedupes across contexts when fetch arity is context-independent', async () => {
    const schema = buildSchema(`type Query { hello: String }`);
    const calls: Array<{ context: unknown }> = [];

    // length < 3 -> independent of context
    const shortFetch = async (_url: string, _init?: RequestInit) => {
      calls.push({ context: undefined });
      await new Promise(r => setTimeout(r, 20));
      return new Response(JSON.stringify({ data: { hello: 'world' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    expect(shortFetch.length).toBeLessThan(3);

    const executor = await httpTransport.getSubgraphExecutor({
      subgraphName: 'test',
      subgraph: schema,
      transportEntry: {
        kind: 'http',
        subgraph: 'test',
        location: 'http://localhost/graphql',
      },
      fetch: shortFetch as any,
      log: { child: () => ({ debug() {}, error() {} }), debug() {}, error() {} } as any,
      getTransportExecutor: async () => {
        throw new Error('not used');
      },
    });

    const doc = parse(`query { hello }`);
    await Promise.all([
      executor({ document: doc, context: { a: 1 }, operationType: 'query' }),
      executor({ document: doc, context: { b: 2 }, operationType: 'query' }),
    ]);
    expect(calls.length).toBe(1);
  });

  it('dedupes across contexts for MeshFetch-style arity-4 fetch', async () => {
    const schema = buildSchema(`type Query { hello: String }`);
    const calls: unknown[] = [];

    // Hive Gateway wrapFetchWithHooks / MeshFetch: (url, options, context, info)
    const contextFetch = async (
      _url: string,
      _init?: RequestInit,
      context?: unknown,
      _info?: unknown,
    ) => {
      calls.push(context);
      await new Promise(r => setTimeout(r, 20));
      return new Response(JSON.stringify({ data: { hello: 'world' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    expect(contextFetch.length).toBeGreaterThanOrEqual(3);

    const executor = await httpTransport.getSubgraphExecutor({
      subgraphName: 'test',
      subgraph: schema,
      transportEntry: {
        kind: 'http',
        subgraph: 'test',
        location: 'http://localhost/graphql',
      },
      fetch: contextFetch as any,
      log: { child: () => ({ debug() {}, error() {} }), debug() {}, error() {} } as any,
      getTransportExecutor: async () => {
        throw new Error('not used');
      },
    });

    const doc = parse(`query { hello }`);
    await Promise.all([
      executor({ document: doc, context: { a: 1 }, operationType: 'query' }),
      executor({ document: doc, context: { b: 2 }, operationType: 'query' }),
      executor({ document: doc, context: { c: 3 }, operationType: 'query' }),
    ]);
    // Cross-client identical queries share one upstream fetch even with MeshFetch.
    expect(calls.length).toBe(1);
  });

  it('does not let transportEntries override cross-context dedupe', async () => {
    const schema = buildSchema(`type Query { hello: String }`);
    let calls = 0;

    const contextFetch = async (
      _url: string,
      _init?: RequestInit,
      _context?: unknown,
      _info?: unknown,
    ) => {
      calls++;
      await new Promise(r => setTimeout(r, 20));
      return new Response(JSON.stringify({ data: { hello: 'world' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const executor = await httpTransport.getSubgraphExecutor({
      subgraphName: 'test',
      subgraph: schema,
      transportEntry: {
        kind: 'http',
        subgraph: 'test',
        location: 'http://localhost/graphql',
        options: {
          // Attempt to force per-context dedupe; transport must keep false.
          deduplicateInflightRequestsPerContext: true,
        } as any,
      },
      fetch: contextFetch as any,
      log: { child: () => ({ debug() {}, error() {} }), debug() {}, error() {} } as any,
      getTransportExecutor: async () => {
        throw new Error('not used');
      },
    });

    const doc = parse(`query { hello }`);
    await Promise.all([
      executor({ document: doc, context: { a: 1 }, operationType: 'query' }),
      executor({ document: doc, context: { b: 2 }, operationType: 'query' }),
    ]);
    expect(calls).toBe(1);
  });
});
