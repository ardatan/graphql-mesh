import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors headers / from:', () => {
  it('resolves from: headers with Fetch request headers before plain context.headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "authorization", from: "authorization" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const fetchHeaders = new Headers();
    fetchHeaders.set('authorization', 'from-fetch');
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        request: { headers: fetchHeaders },
        headers: { authorization: 'from-plain' },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: 'from-fetch' });
  });

  it('joins plain from: header arrays with ", " and skips empty arrays', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "authorization", from: "authorization" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const query = parse(/* GraphQL */ `
      {
        pet(petId: "pet201") {
          name
        }
      }
    `);
    const joined = await execute({
      schema,
      document: query,
      contextValue: {
        request: { headers: { authorization: ['a', 'b'] } },
        headers: { authorization: 'from-context' },
      },
    });
    expect(joined.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: 'a, b' });

    const fallback = await execute({
      schema,
      document: query,
      contextValue: {
        request: { headers: { authorization: [] } },
        headers: { authorization: 'from-context' },
      },
    });
    expect(fallback.errors).toBeUndefined();
    expect(seenHeaders[1]).toMatchObject({ authorization: 'from-context' });
  });

  it('formats embedded object/array header values via shared formatter', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      input MetaInput {
        name: String
      }

      type Query {
        pet(input: MetaInput, tags: [String], petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [
                { name: "x-meta", value: "meta={args.input}" }
                { name: "x-tags", value: "tags={args.tags}" }
                { name: "x-forwarded-for", value: "fwd={$request.headers.x-forwarded-for}" }
              ]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200", input: { name: "Ada" }, tags: ["a", "b"]) {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          'x-forwarded-for': ['1.1.1.1', '2.2.2.2'],
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({
      'x-meta': 'meta={"name":"Ada"}',
      'x-tags': 'tags=["a","b"]',
      'x-forwarded-for': 'fwd=1.1.1.1, 2.2.2.2',
    });
  });

  it('falls back from empty plain-request authorization to context.headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "authorization", from: "authorization" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        request: { headers: { authorization: '' } },
        headers: { authorization: 'Bearer injected' },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: 'Bearer injected' });
  });

  it('interpolates {$request.headers…->first} and bracket keys in Connect HTTP headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [
                { name: "authorization", value: "{$request.headers.authorization->first}" }
                { name: "x-tenant", value: "{$request.headers['x-tenant']->first}" }
                { name: "x-forwarded-for", value: "{$request.headers.x-forwarded-for}" }
              ]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          authorization: 'Bearer secret',
          'x-tenant': 'acme',
          'x-forwarded-for': ['1.1.1.1', '2.2.2.2'],
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(seenHeaders[0]).toMatchObject({
      authorization: 'Bearer secret',
      'x-tenant': 'acme',
      'x-forwarded-for': '1.1.1.1, 2.2.2.2',
    });
  });

  it('interpolates {$request.headers…} bracket accessors in baseURL via Mesh interpolator', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$request.headers['x-upstream-port']->first:4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const withHeader = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          'x-upstream-port': '5555',
        },
      },
    });
    expect(withHeader.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);

    urls.length = 0;
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(missing.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('applies Mesh :default for missing bracketed {$request.headers} without ->first', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "x-tenant", value: "{$request.headers['x-tenant']:public}" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(missing.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ 'x-tenant': 'public' });
  });
});
