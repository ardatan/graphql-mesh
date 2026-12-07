import { resolve } from 'path';
import { buildSchema, OperationTypeNode, parse } from 'graphql';
import { processDirectives } from '@graphql-mesh/transport-connect';
import { normalizedExecutor } from '@graphql-tools/executor';
import { printSchemaWithDirectives } from '@graphql-tools/utils';
import { Response } from '@whatwg-node/fetch';
import { loadGraphQLSchemaFromJSONSchemas } from '../src/loadGraphQLSchemaFromJSONSchemas.js';

const fixturesDir = resolve('packages/loaders/json-schema/test/fixtures');

describe('Query Params', () => {
  it('queryParamsSample with invalid param names', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'test',
          path: '/test',
          method: 'GET',
          queryParamsSample: {
            'foo:bar': 'baz',
          },
        },
      ],
      async fetch(url) {
        return Response.json(decodeURIComponent(url.split('?')[1]));
      },
    });
    expect(printSchemaWithDirectives(schema)).toMatchSnapshot('queryParamsSample');
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test(foo_bar: "baz")
        }
      `),
    });
    expect(result).toEqual({
      data: {
        test: 'foo:bar=baz',
      },
    });
  });

  it('applies static defaults for queryParamsSample-created args', async () => {
    const urls: string[] = [];
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      queryParams: {
        limit: 10,
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'test',
          path: '/test',
          method: 'GET',
          queryParamsSample: {
            limit: 1,
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch(url) {
        urls.push(String(url));
        return Response.json([{ name: 'ok' }]);
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toMatch(/limit:\s*Int\s*=\s*10/);

    const omitted = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test {
            name
          }
        }
      `),
    });
    expect(omitted).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=10');

    urls.length = 0;
    const override = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test(limit: 3) {
            name
          }
        }
      `),
    });
    expect(override).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=3');
  });

  it('applies static loader queryParams as GraphQL arg defaults before compose', async () => {
    const urls: string[] = [];
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      queryParams: {
        limit: 10,
        tenant: '$env.TENANT',
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'test',
          path: '/test',
          method: 'GET',
          queryParamArgMap: {
            limit: 'limit',
          },
          argTypeMap: {
            limit: {
              type: 'integer',
            },
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch(url) {
        urls.push(String(url));
        return Response.json([{ name: 'ok' }]);
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toMatch(/limit:\s*Int\s*=\s*10/);
    expect(sdl).not.toMatch(/tenant:\s*String\s*=\s*"\$env\.TENANT"/);

    const omitted = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test {
            name
          }
        }
      `),
    });
    expect(omitted).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=10');

    urls.length = 0;
    const override = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test(limit: 3) {
            name
          }
        }
      `),
    });
    expect(override).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=3');
    expect(decodeURIComponent(urls[0])).not.toContain('limit=10');
  });

  it('keeps GraphQL defaults for $ref integer query params after dereference', async () => {
    const urls: string[] = [];
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      cwd: fixturesDir,
      queryParams: {
        limit: 10,
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'test',
          path: '/test',
          method: 'GET',
          queryParamArgMap: {
            limit: 'limit',
          },
          argTypeMap: {
            limit: './limit-integer.schema.json',
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch(url) {
        urls.push(String(url));
        return Response.json([{ name: 'ok' }]);
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toMatch(/limit:\s*Int\s*=\s*10/);

    const omitted = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test {
            name
          }
        }
      `),
    });
    expect(omitted).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=10');

    urls.length = 0;
    const override = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          test(limit: 3) {
            name
          }
        }
      `),
    });
    expect(override).toEqual({ data: { test: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('limit=3');
    expect(decodeURIComponent(urls[0])).not.toContain('limit=10');
  });

  it('jsonStringify renamed fields and oneOf survive SDL round-trip', async () => {
    const urls: string[] = [];
    const liveSchema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      queryStringOptions: {
        jsonStringify: true,
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'search',
          path: '/search',
          method: 'GET',
          queryParamArgMap: {
            filter: 'filter',
            intent: 'intent',
          },
          argTypeMap: {
            filter: {
              type: 'object',
              properties: {
                'min-price': { type: 'integer' },
              },
            },
            intent: {
              type: 'object',
              oneOf: [
                {
                  title: 'User Intent',
                  properties: {
                    'user-id': { type: 'string' },
                  },
                },
                {
                  title: 'Wallet Intent',
                  properties: {
                    wallet_id: { type: 'string' },
                  },
                },
              ],
            },
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch() {
        return Response.json([{ name: 'ok' }]);
      },
    });

    const sdl = printSchemaWithDirectives(liveSchema);
    // Remaps are baked into queryParams so they survive print/parse and composition
    // even when @resolveRootField is dropped from the extracted subgraph.
    expect(sdl).toContain('filter: $args.filter { "min-price": min_price }->jsonStringify()');
    expect(sdl).toContain('intent: $args.intent { "user-id": user_id wallet_id }->jsonStringify()');
    expect(sdl).toMatch(/@oneOf/);
    expect(sdl).not.toMatch(/@resolveRootField/);

    const reloaded = processDirectives(
      buildSchema(sdl, { assumeValid: true, assumeValidSDL: true }),
      {
        globalFetch: (async (url: string) => {
          urls.push(String(url));
          return Response.json([{ name: 'ok' }]);
        }) as any,
      },
    );

    const renamed = await normalizedExecutor({
      schema: reloaded,
      document: parse(/* GraphQL */ `
        query {
          search(filter: { min_price: 5 }) {
            name
          }
        }
      `),
    });
    expect(renamed).toEqual({ data: { search: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('filter={"min-price":5}');
    expect(decodeURIComponent(urls[0])).not.toContain('min_price');

    urls.length = 0;
    const oneOf = await normalizedExecutor({
      schema: reloaded,
      document: parse(/* GraphQL */ `
        query {
          search(intent: { User_Intent_Input: { user_id: "u1" } }) {
            name
          }
        }
      `),
    });
    expect(oneOf).toEqual({ data: { search: [{ name: 'ok' }] } });
    expect(decodeURIComponent(urls[0])).toContain('intent={"user-id":"u1"}');
    expect(decodeURIComponent(urls[0])).not.toContain('user_id');
    expect(decodeURIComponent(urls[0])).not.toContain('User_Intent_Input');
  });

  it('jsonStringify renamed oneOf fields survive compose and Gateway extract', async () => {
    const { composeSubgraphs } = await import('@graphql-mesh/fusion-composition');
    const { createGatewayRuntime, useCustomFetch } = await import('@graphql-hive/gateway-runtime');
    const liveSchema = await loadGraphQLSchemaFromJSONSchemas('api', {
      endpoint: 'http://localhost:3000',
      queryStringOptions: {
        jsonStringify: true,
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'search',
          path: '/search',
          method: 'GET',
          queryParamArgMap: {
            intent: 'intent',
          },
          argTypeMap: {
            intent: {
              type: 'object',
              oneOf: [
                {
                  title: 'User Intent',
                  properties: {
                    'min-price': { type: 'integer' },
                  },
                },
                {
                  title: 'Wallet Intent',
                  properties: {
                    wallet_id: { type: 'string' },
                  },
                },
              ],
            },
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch() {
        return Response.json([{ name: 'ok' }]);
      },
    });

    const subgraphSdl = printSchemaWithDirectives(liveSchema);
    expect(subgraphSdl).toContain('"min-price": min_price');
    expect(subgraphSdl).not.toMatch(/@resolveRootField/);
    expect(subgraphSdl).toMatch(/@oneOf/);

    // Compose into a Hive Gateway supergraph; baked remaps must appear in the
    // join__directive connect graph even if input @resolveRootField is absent.
    const composed = composeSubgraphs([{ name: 'api', schema: liveSchema }]);
    expect(composed.errors).toBeUndefined();
    expect(composed.supergraphSdl).toMatch(/min-price/);
    expect(composed.supergraphSdl).toMatch(/min_price/);
    expect(composed.supergraphSdl).toMatch(/jsonStringify\(\)/);

    // Execute through Gateway so the subgraph is extracted from the supergraph
    // (not the original in-memory schema).
    const mockFetch = jest.fn(async (url: string) => {
      void url;
      return Response.json([{ name: 'ok' }]);
    });
    await using runtime = createGatewayRuntime({
      supergraph: composed.supergraphSdl!,
      plugins() {
        return [useCustomFetch(mockFetch)];
      },
      logging: false,
    });
    const res = await runtime.fetch('/graphql', {
      method: 'POST',
      body: JSON.stringify({
        query: `query { search(intent: { User_Intent_Input: { min_price: 5 } }) { name } }`,
      }),
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(res.json()).resolves.toEqual({ data: { search: [{ name: 'ok' }] } });
    expect(mockFetch).toHaveBeenCalled();
    const calledUrl = String(mockFetch.mock.calls[0][0]);
    expect(decodeURIComponent(calledUrl)).toContain('intent={"min-price":5}');
    expect(decodeURIComponent(calledUrl)).not.toContain('min_price');
    expect(decodeURIComponent(calledUrl)).not.toContain('User_Intent_Input');
  });

  it('jsonStringify shared nested oneOf remaps survive Gateway extract', async () => {
    const { composeSubgraphs } = await import('@graphql-mesh/fusion-composition');
    const { createGatewayRuntime, useCustomFetch } = await import('@graphql-hive/gateway-runtime');
    const liveSchema = await loadGraphQLSchemaFromJSONSchemas('api', {
      endpoint: 'http://localhost:3000',
      queryStringOptions: {
        jsonStringify: true,
      },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'search',
          path: '/search',
          method: 'GET',
          queryParamArgMap: {
            intent: 'intent',
          },
          argTypeMap: {
            intent: {
              type: 'object',
              oneOf: [
                {
                  title: 'Label Intent',
                  properties: {
                    details: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                      },
                    },
                  },
                },
                {
                  title: 'Price Intent',
                  properties: {
                    details: {
                      type: 'object',
                      properties: {
                        'min-price': { type: 'integer' },
                      },
                    },
                  },
                },
              ],
            },
          },
          responseSample: [{ name: 'ok' }],
        },
      ],
      async fetch() {
        return Response.json([{ name: 'ok' }]);
      },
    });

    const subgraphSdl = printSchemaWithDirectives(liveSchema);
    expect(subgraphSdl).toContain('details { label "min-price": min_price }');
    expect(subgraphSdl).not.toMatch(/@resolveRootField/);

    const composed = composeSubgraphs([{ name: 'api', schema: liveSchema }]);
    expect(composed.errors).toBeUndefined();
    expect(composed.supergraphSdl).toMatch(/min-price/);

    const mockFetch = jest.fn(async (url: string) => {
      void url;
      return Response.json([{ name: 'ok' }]);
    });
    await using runtime = createGatewayRuntime({
      supergraph: composed.supergraphSdl!,
      plugins() {
        return [useCustomFetch(mockFetch)];
      },
      logging: false,
    });
    const res = await runtime.fetch('/graphql', {
      method: 'POST',
      body: JSON.stringify({
        query: `query {
          search(intent: { Price_Intent_Input: { details: { min_price: 9 } } }) { name }
        }`,
      }),
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(res.json()).resolves.toEqual({ data: { search: [{ name: 'ok' }] } });
    const calledUrl = String(mockFetch.mock.calls[0][0]);
    expect(decodeURIComponent(calledUrl)).toContain('intent={"details":{"min-price":9}}');
    expect(decodeURIComponent(calledUrl)).not.toContain('min_price');
    expect(decodeURIComponent(calledUrl)).not.toContain('Price_Intent_Input');
  });

  it('emits connect queryParams from queryParamArgMap', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'test',
          path: '/test',
          method: 'GET',
          queryParamArgMap: {
            foo: 'foo',
          },
          argTypeMap: {
            foo: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
          },
          responseSample: {
            url: 'http://localhost:3000/test?foo=bar',
          },
        },
      ],
      async fetch(url) {
        return Response.json(decodeURIComponent(url.split('?')[1]));
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('@connect');
    expect(sdl).toContain('foo: $args.foo');
  });
});
