import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors entity $batch', () => {
  it('type-level $this.id still does one HTTP per distinct entity ref (N+1, not batch)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(source: "ecom", http: { GET: "/products/{$this.id}" }, selection: "id name") {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const id = String(url).split('/').pop()!;
        return Response.json({ id, name: `n-${id}` });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '2' },
          { __typename: 'Product', id: '3' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    // Distinct keys: three path-templated GETs (no list queryParams). Same-key
    // resolveReference calls in one tick are not coalesced into a batch endpoint.
    expect(urls).toEqual([
      'https://api.example.com/products/1',
      'https://api.example.com/products/2',
      'https://api.example.com/products/3',
    ]);
    expect(result.data).toEqual({
      _entities: [
        { id: '1', name: 'n-1' },
        { id: '2', name: 'n-2' },
        { id: '3', name: 'n-3' },
      ],
    });
  });

  it('uniques repeated $batch keys on the upstream URL and rematches duplicate stubs', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ id: '1', name: 'One' }]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: 'missing' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://api.example.com/products?id=1&id=missing']);
    expect(result.data).toEqual({
      _entities: [{ id: '1', name: 'One' }, { id: '1', name: 'One' }, null],
    });
  });

  it('batches type-level $batch.queryParams into one HTTP and rematches by key', async () => {
    // Real gateway request: one `_entities` with N representations (not N separate
    // `_entities` HTTP calls). entitiesResolver maps each rep to resolveReference;
    // `$batch` DataLoader coalesces those loads in the same tick into one HTTP.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([
          { id: '2', name: 'Two' },
          { id: '1', name: 'One' },
        ]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '2' },
          { __typename: 'Product', id: 'missing' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe('https://api.example.com/products?id=1&id=2&id=missing');
    expect(result.data).toEqual({
      _entities: [{ id: '1', name: 'One' }, { id: '2', name: 'Two' }, null],
    });
  });

  it('honors batch.maxSize with multiple HTTP chunks', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
          batch: { maxSize: 2 }
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const u = new URL(String(url));
        const ids = u.searchParams.getAll('id');
        return Response.json(ids.map(id => ({ id, name: `n-${id}` })));
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [
          { __typename: 'Product', id: 'a' },
          { __typename: 'Product', id: 'b' },
          { __typename: 'Product', id: 'c' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('id=a');
    expect(urls[0]).toContain('id=b');
    expect(urls[1]).toContain('id=c');
    expect(result.data).toEqual({
      _entities: [
        { id: 'a', name: 'n-a' },
        { id: 'b', name: 'n-b' },
        { id: 'c', name: 'n-c' },
      ],
    });
  });
  it('does not coalesce concurrent executes that omit contextValue', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const id = new URL(String(url)).searchParams.get('id')!;
        return Response.json([{ id, name: `n-${id}` }]);
      }) as any,
    });
    const document = parse(/* GraphQL */ `
      query ($reps: [_Any!]!) {
        _entities(representations: $reps) {
          ... on Product {
            id
            name
          }
        }
      }
    `);

    await Promise.all([
      execute({
        schema,
        document,
        variableValues: { reps: [{ __typename: 'Product', id: '1' }] },
      }),
      execute({
        schema,
        document,
        variableValues: { reps: [{ __typename: 'Product', id: '2' }] },
      }),
    ]);
    expect(urls).toHaveLength(2);
    expect(urls.some(u => u.includes('id=1'))).toBe(true);
    expect(urls.some(u => u.includes('id=2'))).toBe(true);
  });

  it('rematches ID string reps to numeric JSON rows', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([
          { id: 1, name: 'One' },
          { id: 2, name: 'Two' },
        ]);
      }) as any,
    });
    const document = parse(/* GraphQL */ `
      query ($reps: [_Any!]!) {
        _entities(representations: $reps) {
          ... on Product {
            id
            name
          }
        }
      }
    `);

    const result = await execute({
      schema,
      document,
      variableValues: {
        reps: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '2' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toHaveLength(1);
    expect(result.data).toEqual({
      _entities: [
        { id: '1', name: 'One' },
        { id: '2', name: 'Two' },
      ],
    });
  });
});
