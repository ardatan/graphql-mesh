import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors entity $batch loader', () => {
  it('batches $batch body and headers mappings', async () => {
    const urls: string[] = [];
    const posts: Array<{ body: any; header: string | null }> = [];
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
          http: {
            POST: "/products/batch"
            body: "ids: $batch.id"
            headers: [{ name: "X-Batch-Size", value: "{$batch.id->size}" }]
          }
          selection: "id title: name"
        ) {
        id: ID!
        title: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string, init?: any) => {
        urls.push(String(url));
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        const header = init?.headers?.['x-batch-size'] ?? init?.headers?.['X-Batch-Size'] ?? null;
        posts.push({ body, header: header != null ? String(header) : null });
        return Response.json([
          { id: 'y', name: 'Why' },
          { id: 'x', name: 'Ex' },
        ]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              title
            }
          }
        }
      `),
      variableValues: {
        reps: [
          { __typename: 'Product', id: 'x' },
          { __typename: 'Product', id: 'y' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://api.example.com/products/batch']);
    expect(posts).toEqual([{ body: { ids: ['x', 'y'] }, header: '2' }]);
    expect(result.data).toEqual({
      _entities: [
        { id: 'x', title: 'Ex' },
        { id: 'y', title: 'Why' },
      ],
    });
  });

  it('single representation still sends a one-element $batch list', async () => {
    // Federation `_entities` with one rep is normal. `$batch.id` is still a list
    // (`ids: ["solo"]`), not a bare scalar; DataLoader batch fn receives length 1.
    const posts: any[] = [];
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
          http: { POST: "/products/batch", body: "ids: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: any) => {
        posts.push(init?.body ? JSON.parse(String(init.body)) : null);
        return Response.json([{ id: 'solo', name: 'Only' }]);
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
        reps: [{ __typename: 'Product', id: 'solo' }],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(posts).toEqual([{ ids: ['solo'] }]);
    expect(result.data).toEqual({ _entities: [{ id: 'solo', name: 'Only' }] });
  });

  it('same-subgraph stubs: N missing-field fills in one tick coalesce to one $batch HTTP', async () => {
    // Hive stub hydration (hydrateEntityStubFieldResolvers) calls resolveReference
    // once per parent when a selected field is absent. DataLoader must key by
    // context (or a stable no-context sentinel), never by `info`, or each field
    // gets its own loader and `$batch` becomes N single-id HTTP calls.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        reviews: [Review!]!
          @connect(
            source: "ecom"
            http: { GET: "/reviews" }
            selection: "id product: { id: productId }"
          )
      }

      type Review {
        id: ID!
        product: Product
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
        const href = String(url);
        urls.push(href);
        if (href.includes('/reviews')) {
          return Response.json([
            { id: 'r1', productId: '1' },
            { id: 'r2', productId: '2' },
            { id: 'r3', productId: '3' },
          ]);
        }
        const u = new URL(href);
        const ids = u.searchParams.getAll('id');
        return Response.json(ids.map(id => ({ id, name: `n-${id}` })));
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          reviews {
            id
            product {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const productUrls = urls.filter(u => u.includes('/products'));
    expect(productUrls).toHaveLength(1);
    expect(productUrls[0]).toContain('id=1');
    expect(productUrls[0]).toContain('id=2');
    expect(productUrls[0]).toContain('id=3');
    expect(result.data).toEqual({
      reviews: [
        { id: 'r1', product: { id: '1', name: 'n-1' } },
        { id: 'r2', product: { id: '2', name: 'n-2' } },
        { id: 'r3', product: { id: '3', name: 'n-3' } },
      ],
    });
  });

  it('separate GraphQL executes do not share the $batch DataLoader across ticks', async () => {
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

    await execute({
      schema,
      document,
      variableValues: { reps: [{ __typename: 'Product', id: '1' }] },
    });
    await execute({
      schema,
      document,
      variableValues: { reps: [{ __typename: 'Product', id: '2' }] },
    });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('id=1');
    expect(urls[1]).toContain('id=2');
  });

  it('rejects type-level @connect that mixes $batch and $this', () => {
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
          http: { GET: "/products/{$this.id}", queryParams: "also: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    expect(() => processConnectDirectives(buildSchema(sdl), {})).toThrow(/\$batch and \$this/);
  });

  it('does not coalesce concurrent executes that reuse one contextValue', async () => {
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

    const sharedContext = {};
    await Promise.all([
      execute({
        schema,
        document,
        contextValue: sharedContext,
        variableValues: { reps: [{ __typename: 'Product', id: '1' }] },
      }),
      execute({
        schema,
        document,
        contextValue: sharedContext,
        variableValues: { reps: [{ __typename: 'Product', id: '2' }] },
      }),
    ]);
    expect(urls).toHaveLength(2);
    expect(urls.some(u => u.includes('id=1'))).toBe(true);
    expect(urls.some(u => u.includes('id=2'))).toBe(true);
  });
});
