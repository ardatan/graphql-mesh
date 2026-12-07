import { buildSchema, execute, parse, type GraphQLScalarType } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { processDirectives } from '../src/directives/process.js';
import { processScalarType } from '../src/directives/scalars.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors HTTP templates / interpolation', () => {
  it('interpolates $context.headers bracket accessors with defaults in baseURL', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:4001}" }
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
          'x-upstream-port': '5555',
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);
  });

  it('preserves colons inside Mesh :default URL values', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "{$context.headers['x-upstream-origin']:https://example.com:8443}" }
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
    const result = await execute({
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
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://example.com:8443/pet/pet200']);
  });

  it('uses Mesh :default when $context.headers bracket accessor is missing', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:4001}" }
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
    const result = await execute({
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
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('uses ?? when $context.headers bracket accessor is missing', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port'] ?? 4001}" }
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
    const result = await execute({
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
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('keeps a quoted ?? fallback inside a {$...} path template', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        item(id: String): Item
          @connect(
            source: "Pets"
            http: { GET: "/items/{$args.id ?? $(\\"unknown\\")}" }
            selection: "name"
          )
      }

      type Item {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            name
          }
        }
      `),
    });
    expect(missing.errors).toBeUndefined();
    const present = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($id: String) {
          item(id: $id) {
            name
          }
        }
      `),
      variableValues: { id: 'abc' },
    });
    expect(present.errors).toBeUndefined();
    expect(urls).toEqual([
      'http://localhost:4001/items/unknown',
      'http://localhost:4001/items/abc',
    ]);
  });

  it('expands $(...) literals inside Mesh :default values', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:$(4001)}" }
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
    const result = await execute({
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
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('path-encodes quoted ?? fallbacks that contain braces', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        item(id: String): Item
          @connect(
            source: "Pets"
            http: { GET: "/items/{$args.id ?? $(\\"a{b}\\")}" }
            selection: "name"
          )
      }

      type Item {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/items/a%7Bb%7D']);
  });

  it('does not re-parse evaluated ?? header values as templates', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const prevSecret = process.env.SECRET;
    process.env.SECRET = 'should-not-leak';
    try {
      const schema = buildSchema(/* GraphQL */ `
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        directive @connect(
          source: String
          http: ConnectHTTP
          selection: String!
        ) repeatable on FIELD_DEFINITION
        input SourceHTTP {
          baseURL: String!
        }
        input HTTPHeaderMapping {
          name: String!
          value: String
          from: String
        }
        input ConnectHTTP {
          GET: String
          headers: [HTTPHeaderMapping!]
        }
        extend schema @source(name: "api", http: { baseURL: "https://api.example.test" })
        type Query {
          ping(token: String): String
            @connect(
              source: "api"
              http: {
                GET: "/ping"
                headers: [{ name: "x-token", value: "{$args.token ?? \\"anonymous\\"}" }]
              }
              selection: "$.ok"
            )
        }
      `);
      const executable = processDirectives(schema, {
        globalFetch: async (_url, init) => {
          seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
          return Response.json({ ok: 'yes' });
        },
      });
      const res = await execute({
        schema: executable,
        document: parse('query ($token: String) { ping(token: $token) }'),
        variableValues: { token: '{env.SECRET}' },
      });
      expect(res.errors).toBeUndefined();
      expect(res.data).toEqual({ ping: 'yes' });
      expect(seenHeaders[0]).toMatchObject({ 'x-token': '{env.SECRET}' });
      expect(seenHeaders[0]['x-token']).not.toContain('should-not-leak');
    } finally {
      if (prevSecret === undefined) {
        delete process.env.SECRET;
      } else {
        process.env.SECRET = prevSecret;
      }
    }
  });

  it('still expands a standalone $("...") literal outside braces', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: { GET: "/prefix-$(\\"pet\\")/{$args.petId}" }
            selection: "name"
          )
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
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/prefix-pet/pet200']);
  });

  it('uses ?? in baseURL when $context.headers bracket accessor is present', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port'] ?? 4001}" }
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
          'x-upstream-port': '5555',
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);
  });
});
