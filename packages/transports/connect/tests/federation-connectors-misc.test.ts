import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { processDirectives } from '../src/directives/process.js';
import transport from '../src/index.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors misc HTTP / federation', () => {
  it('bakes Mesh _response with Apollo-portable selection + runtime url/statusText/headers', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar JSON
      schema @source(name: "meta", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        thing: Thing
          @connect(
            source: "meta"
            http: { GET: "/thing" }
            selection: """
            $ _response: { method: $("GET") status: $status body: $ }
            """
          )
      }
      type Thing {
        id: ID
        _response: ResponseMetadata
      }
      type ResponseMetadata {
        url: String
        method: String
        status: Int
        statusText: String
        headers: JSON
        body: JSON
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async () =>
        Response.json(
          { id: '1' },
          { status: 201, statusText: 'Created', headers: { 'x-trace': 'abc' } },
        )) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          thing {
            id
            _response {
              url
              method
              status
              statusText
              headers
              body
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      thing: {
        id: '1',
        _response: {
          url: 'https://api.example.com/thing',
          method: 'GET',
          status: 201,
          statusText: 'Created',
          headers: expect.objectContaining({ 'x-trace': 'abc' }),
          body: { id: '1' },
        },
      },
    });
  });

  it('merges baked requestBaseBody literals under $args.input in http.body', async () => {
    const bodies: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { baseURL: "http://localhost" }) {
        query: Query
      }

      type Query {
        create(input: CreateInput!): Ok
          @connect(
            source: "API"
            http: {
              POST: "/items"
              body: """
              {
                api_key: $("secret")
                ...$args.input
              }
              """
            }
            selection: "ok"
          )
      }

      input CreateInput {
        name: String
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ''));
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          create(input: { name: "Ada" }) {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(JSON.parse(bodies[0])).toEqual({ api_key: 'secret', name: 'Ada' });
  });

  it('preserves literal ampersands in connector path segments under url-join@6', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { baseURL: "https://example.com" }) {
        query: Query
      }

      type Query {
        item: Ok @connect(source: "API", http: { GET: "/a&b" }, selection: "ok")
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(url);
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://example.com/a&b']);
  });

  it.each([
    ['/users:lookup', 'users:lookup'],
    ['users:lookup', 'users:lookup'],
    ['/pets/1', 'pets/1'],
    ['pets/1', 'pets/1'],
    ['/', '/'],
  ])('keeps relative connector path %s relative when no baseURL is set', async (path, expected) => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { baseURL: "", headers: [] }) {
        query: Query
      }

      type Query {
        item: Ok @connect(source: "API", http: { GET: ${JSON.stringify(path)} }, selection: "ok")
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(url);
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual([expected]);
  });

  it('rejects core/v0.1 pubsub imports in transport-connect getSubgraphExecutor and accepts pubsub/v0.1', () => {
    const makeSubgraph = (linkUrl: string, importArg: string) =>
      buildSchema(
        /* GraphQL */ `
          ${CONNECTOR_DIRECTIVES}
          directive @pubsubOperation(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION
          extend schema @link(url: "${linkUrl}", import: ${importArg})

          type Query {
            ok: String
          }
          type Subscription {
            itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
          }
        `,
        { assumeValid: true, assumeValidSDL: true },
      );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph('https://specs.graphql-mesh.dev/core/v0.1', '["@pubsubOperation"]'),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph('https://specs.graphql-mesh.dev/core/v0.1', '"@pubsubOperation"'),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph(
          'https://specs.graphql-mesh.dev/pubsub/v0.1',
          '["@pubsubOperation"]',
        ),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).not.toThrow();
  });

  it('sends explicitly empty string args in both {args.*} and {$args.*} connect headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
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
        ping(legacyToken: String, dollarToken: String): String
          @connect(
            source: "api"
            http: {
              GET: "/ping"
              headers: [
                { name: "x-legacy", value: "{args.legacyToken}" }
                { name: "x-dollar", value: "{$args.dollarToken}" }
              ]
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
      document: parse('{ ping(legacyToken: "", dollarToken: "") }'),
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({ ping: 'yes' });
    expect(seenHeaders[0]).toMatchObject({ 'x-legacy': '', 'x-dollar': '' });
  });

  it('skips empty nested-arg headers when the leaf path is missing', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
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
      input AuthInput {
        token: String
      }
      extend schema @source(name: "api", http: { baseURL: "https://api.example.test" })
      type Query {
        ping(input: AuthInput): String
          @connect(
            source: "api"
            http: {
              GET: "/ping"
              headers: [{ name: "authorization", value: "{args.input.token}" }]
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
    const missing = await execute({
      schema: executable,
      document: parse('{ ping(input: {}) }'),
    });
    expect(missing.errors).toBeUndefined();
    expect(seenHeaders[0]?.authorization).toBeUndefined();

    seenHeaders.length = 0;
    const empty = await execute({
      schema: executable,
      document: parse('{ ping(input: { token: "" }) }'),
    });
    expect(empty.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: '' });
  });
});

describe('Federation Connectors $config via transport options', () => {
  it('interpolates $config in headers, queryParams, and path from processConnectDirectives', async () => {
    const urls: string[] = [];
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        withConfig: [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/{$config.tenant}/items"
              headers: [{ name: "x-api-key", value: "{$config.apiKey}" }]
              queryParams: "tenant: $config.tenant"
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      config: { tenant: 'acme', apiKey: 'secret' },
      globalFetch: (async (url: string, init?: RequestInit) => {
        urls.push(String(url));
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          withConfig {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('/acme/items');
    expect(decoded).toContain('tenant=acme');
    expect(seenHeaders[0]).toMatchObject({ 'x-api-key': 'secret' });
  });

  it('reads config from processDirectives / ConnectTransportOptions shape', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        withConfig: [Pet]
          @connect(
            source: "api"
            http: { GET: "/items", queryParams: "tenant: $config.tenant" }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processDirectives(buildSchema(sdl), {
      config: { tenant: 'from-transport' },
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          withConfig {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(decodeURIComponent(urls[0])).toContain('tenant=from-transport');
  });

  it('keeps @transport config when processDirectives config arg is undefined', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar ObjMap
      directive @transport(
        subgraph: String
        kind: String
        location: String
        options: ObjMap
      ) on SCHEMA
      schema
        @source(name: "api", http: { baseURL: "http://localhost:3000" })
        @transport(
          kind: "connect"
          subgraph: "api"
          options: { config: { tenant: "from-sdl" } }
        ) {
        query: Query
      }

      type Query {
        withConfig: [Pet]
          @connect(
            source: "api"
            http: { GET: "/items", queryParams: "tenant: $config.tenant" }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processDirectives(buildSchema(sdl, { assumeValid: true, assumeValidSDL: true }), {
      // Explicit undefined must not wipe `@transport(options.config)`.
      config: undefined,
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          withConfig {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(decodeURIComponent(urls[0])).toContain('tenant=from-sdl');
  });

  it('resolves $config inside $args.input { … } body subselections', async () => {
    const bodies: unknown[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        create(input: PetInput!): Pet
          @connect(
            source: "api"
            http: {
              POST: "/items"
              body: """
              $args.input {
                name
                tenant: $config.tenant
              }
              """
            }
            selection: "name"
          )
      }

      input PetInput {
        name: String!
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      config: { tenant: 'acme' },
      globalFetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          create(input: { name: "Bob" }) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(bodies[0]).toEqual({ name: 'Bob', tenant: 'acme' });
  });

  it('does not mutate transport config when selection returns $config', async () => {
    const config = { settings: { tenant: 'acme' } };
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar JSON
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        settings: JSON
          @connect(
            source: "api"
            http: { GET: "/ignored" }
            selection: "$config.settings"
          )
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      config,
      globalFetch: (async () => Response.json({})) as any,
    });
    const doc = parse(/* GraphQL */ `
      {
        settings
      }
    `);
    const first = await execute({ schema, document: doc });
    expect(first.errors).toBeUndefined();
    expect(first.data).toEqual({ settings: { tenant: 'acme' } });
    // Second call must not throw TypeError from redefining non-configurable getters
    // on the shared transport config object.
    const second = await execute({ schema, document: doc });
    expect(second.errors).toBeUndefined();
    expect(second.data).toEqual({ settings: { tenant: 'acme' } });
    expect(Object.getOwnPropertyDescriptor(config.settings, '$url')).toBeUndefined();
    expect(config.settings).toEqual({ tenant: 'acme' });
  });
});
