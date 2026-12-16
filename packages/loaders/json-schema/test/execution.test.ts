import { OperationTypeNode, parse } from 'graphql';
import { getHeadersObj } from '@graphql-mesh/utils';
import { normalizedExecutor } from '@graphql-tools/executor';
import { Request, Response } from '@whatwg-node/fetch';
import loadGraphQLSchemaFromJSONSchemas from '../src/index.js';

describe('Execution', () => {
  it('should not send headers with empty value', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      async fetch(info: RequestInfo, init?: RequestInit) {
        let request: Request;
        if (typeof info !== 'object') {
          request = new Request(info, init);
        } else {
          request = info;
        }
        return Response.json(getHeadersObj(request.headers));
      },
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          method: 'GET',
          field: 'test',
          path: '/test',
          headers: {
            test: '{context.test}',
          },
          responseSchema: {
            title: 'Test',
            type: 'object',
            properties: {
              test: {
                type: 'string',
              },
            },
          },
        },
      ],
    });

    const query = /* GraphQL */ `
      query Test {
        test {
          test
        }
      }
    `;

    const result = await normalizedExecutor({
      schema,
      document: parse(query),
      contextValue: {
        test: 'TEST',
      },
    });

    expect(result).toEqual({
      data: {
        test: {
          test: 'TEST',
        },
      },
    });

    const result2 = await normalizedExecutor({
      schema,
      document: parse(query),
      contextValue: {},
    });

    expect(result2).toEqual({
      data: {
        test: {
          test: null,
        },
      },
    });
  });
  describe('Query Stringify Configuration', () => {
    it('should not send array values without indices by default', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test',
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
              url: 'http://localhost:3000/test?foo=bar&foo=baz',
            },
          },
        ],
      });
      const query = /* GraphQL */ `
        query Test {
          test(foo: ["bar", "baz"]) {
            url
          }
        }
      `;
      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });
      expect(result).toEqual({
        data: {
          test: {
            url: 'http://localhost:3000/test?foo=bar&foo=baz',
          },
        },
      });
    });
    it('should not send array values with indices if configured', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        queryStringOptions: {
          indices: true,
        },
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test',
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
              url: 'http://localhost:3000/test?foo=bar&foo=baz',
            },
          },
        ],
      });
      const query = /* GraphQL */ `
        query Test {
          test(foo: ["bar", "baz"]) {
            url
          }
        }
      `;
      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });
      // queryStringOptions.indices is not applied to queryParams; arrays repeat.
      expect(result).toEqual({
        data: {
          test: {
            url: 'http://localhost:3000/test?foo=bar&foo=baz',
          },
        },
      });
    });
    it('should not add indices if arrayFormat is configured to brackets', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        queryStringOptions: {
          arrayFormat: 'brackets',
        },
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test',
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
              url: 'http://localhost:3000/test?foo[]=bar&foo[]=baz',
            },
          },
        ],
      });
      const query = /* GraphQL */ `
        query Test {
          test(foo: ["bar", "baz"]) {
            url
          }
        }
      `;
      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });
      expect(result).toEqual({
        data: {
          test: {
            url: `http://localhost:3000/test?foo${encodeURIComponent(
              '[]',
            )}=bar&foo${encodeURIComponent('[]')}=baz`,
          },
        },
      });
    });
    it('should add brackets even if there is a single item in the array and arrayFormat is brackets together with commaRoundTrip: true', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        queryStringOptions: {
          arrayFormat: 'brackets',
        },
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test',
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
              url: 'http://localhost:3000/test?foo[]=bar',
            },
          },
        ],
      });
      const query = /* GraphQL */ `
        query Test {
          test(foo: ["bar"]) {
            url
          }
        }
      `;
      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });
      expect(result).toEqual({
        data: {
          test: {
            url: `http://localhost:3000/test?foo${encodeURIComponent('[]')}=bar`,
          },
        },
      });
    });
    it('jsonStringify', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        queryStringOptions: {
          jsonStringify: true,
        },
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test',
            queryParamArgMap: {
              foo: 'foo',
            },
            argTypeMap: {
              foo: {
                type: 'object',
                properties: {
                  bar: {
                    type: 'string',
                  },
                },
              },
            },
            responseSample: {
              url: 'http://localhost:3000/test?foo={"bar":"baz"}',
            },
          },
        ],
      });
      const query = /* GraphQL */ `
        query Test {
          test(foo: { bar: "baz" }) {
            url
          }
        }
      `;
      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });
      expect(result).toEqual({
        data: {
          test: {
            url: `http://localhost:3000/test?foo=${encodeURIComponent('{"bar":"baz"}')}`,
          },
        },
      });
    });
  });
  describe('Sanization', () => {
    it('should recover escaped input field names before preparing the request for GET', async () => {
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          return new Response(
            JSON.stringify({
              url: request.url,
            }),
            {
              headers: {
                'Content-Type': 'application/json',
              },
            },
          );
        },
        endpoint: 'http://localhost:3000',
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'GET',
            path: '/test?foo-bar={args.foo_bar}',
            responseSample: {
              url: 'http://localhost:3000/test?foo-bar=baz',
            },
          },
        ],
      });

      const query = /* GraphQL */ `
        query Test {
          test(foo_bar: "baz") {
            url
          }
        }
      `;

      const result = await normalizedExecutor({
        schema,
        document: parse(query),
      });

      expect(result).toEqual({
        data: {
          test: {
            url: `http://localhost:3000/test?foo-bar=baz`,
          },
        },
      });
    });
    it('should recover escaped input field names before preparing the request for POST', async () => {
      const expectedInput = {
        'foo-bar': 'baz',
      };
      let receivedInput: typeof expectedInput;
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        async fetch(info: RequestInfo, init?: RequestInit) {
          let request: Request;
          if (typeof info !== 'object') {
            request = new Request(info, init);
          } else {
            request = info;
          }
          receivedInput = await request.json();
          return Response.json({});
        },
        endpoint: 'http://localhost:3000',
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'test',
            method: 'POST',
            path: '/test',
            requestSample: expectedInput,
          },
        ],
      });

      const query = /* GraphQL */ `
        query Test {
          test(input: { foo_bar: "baz" }) {
            foo_bar
          }
        }
      `;

      await normalizedExecutor({
        schema,
        document: parse(query),
      });

      expect(receivedInput).toEqual(expectedInput);
    });
  });
  it('List results', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
      cwd: __dirname,
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'getTest',
          method: 'GET',
          path: '/test',
          responseSchema: './fixtures/list-results.schema.json#/definitions/Test',
        },
      ],
      fetch: async () => Response.json(['foo', 'bar', 'baz']),
    });
    const query = /* GraphQL */ `
      query Test {
        getTest
      }
    `;
    const result = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    expect(result).toEqual({
      data: {
        getTest: ['foo', 'bar', 'baz'],
      },
    });
  });

  it('maps remapped enums in bodies and unions; null parent and missing enum stay null (#10198)', async () => {
    const sent: string[] = [];
    const responses: Record<string, unknown> = {
      'GET /customers/full': { id: 'full', terms: 30, address: { city: 'Haifa' } },
      'GET /customers/bare': { id: 'bare' },
      'POST /customers': { id: 'new', terms: 30 },
    };
    const schema = await loadGraphQLSchemaFromJSONSchemas('Shop', {
      cwd: __dirname,
      endpoint: 'https://shop.example',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'customer',
          path: '/customers/{args.id}',
          method: 'GET',
          argTypeMap: { id: { type: 'string' } },
          responseSchema: './fixtures/10198-shop.schema.json#/$defs/Customer',
        },
        {
          type: OperationTypeNode.MUTATION,
          field: 'addCustomer',
          path: '/customers',
          method: 'POST',
          requestSchema: './fixtures/10198-shop.schema.json#/$defs/CustomerInput',
          responseSchema: './fixtures/10198-shop.schema.json#/$defs/CustomerOrError',
        },
      ],
      fetch: async (url, init) => {
        const key = `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`;
        sent.push(init?.body ? `${key} ${init.body}` : key);
        return Response.json(responses[key]);
      },
    });

    // Closed oneOf members must carry additionalProperties:false on GraphQL
    // extensions so Connectors abstract-type emit is not skipped (#10198 CR).
    const customerType = schema.getType('_DOLLAR_defs_Customer');
    const errorType = schema.getType('_DOLLAR_defs_ErrorResponse');
    expect((customerType as any)?.extensions?.additionalProperties).toBe(false);
    expect((errorType as any)?.extensions?.additionalProperties).toBe(false);
    const addCustomer = schema.getMutationType()?.getFields().addCustomer;
    const connectSel = (addCustomer as any)?.extensions?.directives?.connect?.[0]?.selection as
      string | undefined;
    expect(connectSel).toMatch(/__typename:\s*"_DOLLAR_defs_Customer"/);
    expect(connectSel).toMatch(/__typename:\s*"_DOLLAR_defs_ErrorResponse"/);

    const full = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          full: customer(id: "full") {
            id
            terms
            address {
              city
            }
          }
        }
      `),
    });
    expect(full).toEqual({
      data: {
        full: { id: 'full', terms: '_30', address: { city: 'Haifa' } },
      },
    });

    const bare = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          bare: customer(id: "bare") {
            id
            terms
            address {
              city
            }
          }
        }
      `),
    });
    expect(bare).toEqual({
      data: {
        bare: { id: 'bare', terms: null, address: null },
      },
    });

    const mutation = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          addCustomer(input: { name: "n", terms: _30, since: "2026-12-16" }) {
            __typename
            ... on _DOLLAR_defs_Customer {
              id
              terms
            }
            ... on _DOLLAR_defs_ErrorResponse {
              errorCode
            }
          }
        }
      `),
    });
    expect(mutation).toEqual({
      data: {
        addCustomer: {
          __typename: '_DOLLAR_defs_Customer',
          id: 'new',
          terms: '_30',
        },
      },
    });
    expect(sent).toEqual([
      'GET /customers/full',
      'GET /customers/bare',
      'POST /customers {"name":"n","terms":30,"since":"2026-12-16"}',
    ]);
  });

  it('supports {$args.*} in operation path and {$env.*} in operationHeaders and schemaHeaders', async () => {
    const prevToken = process.env.MESH_TEST_JSONSCHEMA_TOKEN;
    process.env.MESH_TEST_JSONSCHEMA_TOKEN = 'tok-123';
    try {
      const requestedUrls: string[] = [];
      const seenAuthHeaders: string[] = [];
      const schema = await loadGraphQLSchemaFromJSONSchemas('test', {
        cwd: __dirname,
        endpoint: 'http://localhost:3000',
        operationHeaders: {
          authorization: 'Bearer {$env.MESH_TEST_JSONSCHEMA_TOKEN}',
        },
        operations: [
          {
            type: OperationTypeNode.QUERY,
            field: 'book',
            method: 'GET',
            path: '/books/{$args.id}',
            responseSample: { id: '1', title: 'Dune' },
          },
        ],
        fetch: async (url, init) => {
          requestedUrls.push(String(url));
          seenAuthHeaders.push(new Headers(init?.headers).get('authorization') ?? '');
          return Response.json({ id: '99', title: 'Foundation' });
        },
      });
      const result = await normalizedExecutor({
        schema,
        document: parse(/* GraphQL */ `
          query {
            book(id: "99") {
              id
              title
            }
          }
        `),
      });
      expect(result).toEqual({
        data: {
          book: { id: '99', title: 'Foundation' },
        },
      });
      expect(requestedUrls).toEqual(['http://localhost:3000/books/99']);
      expect(seenAuthHeaders).toEqual(['Bearer tok-123']);
    } finally {
      if (prevToken === undefined) delete process.env.MESH_TEST_JSONSCHEMA_TOKEN;
      else process.env.MESH_TEST_JSONSCHEMA_TOKEN = prevToken;
    }
  });
});
