/* eslint-disable import/no-nodejs-modules */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSchema, parse, print } from 'graphql';
import { validateSDL } from 'graphql/validation/validate.js';
import { composeAnnotatedSubgraphs, getAnnotatedSubgraphs } from '@graphql-mesh/fusion-composition';
import {
  composeSubgraphsForHive,
  createExternalCompositionHandler,
  DEFAULT_HOST,
  DEFAULT_PORT,
  extractPublicSdl,
  resolveConfigFromEnv,
  SIGNATURE_HEADER_NAME,
  signHivePayload,
  verifyHiveSignature,
  type CompositionFailure,
  type CompositionSuccess,
} from '../src/index.js';
import { createExternalCompositionServer } from '../src/node.js';

const TEST_SECRET = 'test-hive-external-composition-secret';

const RAW_CONNECTORS_USERS_SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
    @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
    @source(name: "usersApi", http: { baseURL: "https://users.example.com" })

  type Query {
    user(id: ID!): User
      @connect(
        source: "usersApi"
        http: { GET: "/users/{$args.id}" }
        selection: "id name"
        entity: true
      )
  }

  type User @key(fields: "id") {
    id: ID!
    name: String
  }
`;

const FEDERATION_REVIEWS_SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key", "@external"])

  extend type User @key(fields: "id") {
    id: ID! @external
    reviews: [Review!]!
  }

  type Review {
    id: ID!
    body: String!
  }
`;

async function startServer(
  options: Partial<Parameters<typeof createExternalCompositionServer>[0]> = {},
): Promise<{ server: Server; baseUrl: string }> {
  const server = createExternalCompositionServer({
    secret: TEST_SECRET,
    ...options,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

async function stopServer(server: Server | undefined): Promise<void> {
  if (!server) {
    return;
  }
  server.closeAllConnections?.();
  await new Promise<void>(resolve => {
    server.close(() => resolve());
  });
}

describe('@graphql-mesh/hive-external-composition', () => {
  describe('signature verification (WebCrypto)', () => {
    it('accepts a valid HMAC-SHA256 signature over the raw body', async () => {
      const rawBody = '[{"name":"users","sdl":"type Query { ok: Boolean }"}]';
      const signature = await signHivePayload(rawBody, TEST_SECRET);
      expect(
        await verifyHiveSignature({
          body: rawBody,
          signature,
          secret: TEST_SECRET,
        }),
      ).toBeUndefined();
    });

    it('rejects a bad signature', async () => {
      const rawBody = '[{"name":"users","sdl":"type Query { ok: Boolean }"}]';
      const wrongSecretSig = await signHivePayload(rawBody, 'wrong-secret');
      expect(
        await verifyHiveSignature({
          body: rawBody,
          signature: wrongSecretSig,
          secret: TEST_SECRET,
        }),
      ).toBe('ERR_INVALID_SIGNATURE');
      expect(
        await verifyHiveSignature({
          body: rawBody,
          signature: 'not-even-the-right-length',
          secret: TEST_SECRET,
        }),
      ).toBe('ERR_INVALID_SIGNATURE');
      expect(
        await verifyHiveSignature({
          body: rawBody,
          signature: (await signHivePayload(rawBody, TEST_SECRET)).toUpperCase(),
          secret: TEST_SECRET,
        }),
      ).toBe('ERR_INVALID_SIGNATURE');
    });

    it('rejects missing signature and empty body', async () => {
      expect(
        await verifyHiveSignature({
          body: '[]',
          signature: undefined,
          secret: TEST_SECRET,
        }),
      ).toBe('ERR_INVALID_SIGNATURE');
      expect(
        await verifyHiveSignature({
          body: '',
          signature: await signHivePayload('', TEST_SECRET),
          secret: TEST_SECRET,
        }),
      ).toBe('ERR_EMPTY_BODY');
    });
  });

  describe('environment configuration', () => {
    it('applies defaults and validates SECRET and PORT', () => {
      expect(resolveConfigFromEnv({ SECRET: 'my-secret' })).toMatchObject({
        secret: 'my-secret',
        port: DEFAULT_PORT,
        host: DEFAULT_HOST,
      });
      expect(
        resolveConfigFromEnv({ SECRET: 'my-secret', PORT: '4001', HOST: '127.0.0.1' }),
      ).toMatchObject({
        secret: 'my-secret',
        port: 4001,
        host: '127.0.0.1',
      });
      expect(() => resolveConfigFromEnv({})).toThrow(/SECRET/);
      expect(() => resolveConfigFromEnv({ SECRET: 'my-secret', PORT: 'not-a-port' })).toThrow(
        /PORT/,
      );
    });
  });

  describe('Fetch API adapter (no Node server)', () => {
    it('handles GET /health, POST /compose, signature checks, and schema validation via Request/Response', async () => {
      const handler = createExternalCompositionHandler({ secret: TEST_SECRET });

      const healthRes = await handler.fetch(new Request('https://composition.example.com/health'));
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: 'ok' });

      const headHealthRes = await handler.fetch(
        new Request('https://composition.example.com/health', { method: 'HEAD' }),
      );
      expect(headHealthRes.status).toBe(200);
      expect(await headHealthRes.text()).toBe('');

      const notFoundRes = await handler.fetch(
        new Request('https://composition.example.com/does-not-exist'),
      );
      expect(notFoundRes.status).toBe(404);

      const methodNotAllowedRes = await handler.fetch(
        new Request('https://composition.example.com/compose', { method: 'GET' }),
      );
      expect(methodNotAllowedRes.status).toBe(405);
      expect(methodNotAllowedRes.headers.get('allow')).toBe('POST');

      // Connectors + Federation composition directly through Request/Response.
      const rawBody = JSON.stringify(
        [
          {
            name: 'users',
            url: 'https://users.example.com',
            sdl: RAW_CONNECTORS_USERS_SDL,
          },
          {
            name: 'reviews',
            url: 'https://reviews.example.com/graphql',
            sdl: FEDERATION_REVIEWS_SDL,
          },
        ],
        null,
        2,
      );
      const signature = await signHivePayload(rawBody, TEST_SECRET);

      const composeRes = await handler.fetch(
        new Request('https://composition.example.com/compose', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SIGNATURE_HEADER_NAME]: signature,
          },
          body: rawBody,
        }),
      );
      expect(composeRes.status).toBe(200);
      const composed = (await composeRes.json()) as CompositionSuccess;
      expect(composed.type).toBe('success');
      expect(composed.result.supergraph).toContain('https://specs.apollo.dev/connect/v0.4');
      expect(composed.result.supergraph).toContain('name: "connect"');
      expect(validateSDL(parse(composed.result.sdl))).toEqual([]);

      // Invalid body schema (missing required sdl) is caught by feTS TypeBox
      // validation AFTER signature verification and formatted in Hive's failure shape.
      const badSchemaBody = JSON.stringify([{ name: 'users' }]);
      const badSchemaRes = await handler.fetch(
        new Request('https://composition.example.com/compose', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SIGNATURE_HEADER_NAME]: await signHivePayload(badSchemaBody, TEST_SECRET),
          },
          body: badSchemaBody,
        }),
      );
      expect(badSchemaRes.status).toBe(400);
      const badSchemaJson = (await badSchemaRes.json()) as CompositionFailure;
      expect(badSchemaJson.type).toBe('failure');
      expect(badSchemaJson.result.errors.length).toBeGreaterThan(0);
      expect(badSchemaJson.result.errors[0].source).toBe('composition');
    });

    it('validates requests without eval or new Function (Cloudflare Workers fallback)', async () => {
      const originalFunction = globalThis.Function;
      const blockedFunction = function BlockedFunction() {
        throw new EvalError('Code generation from strings disallowed for this context');
      } as unknown as FunctionConstructor;

      globalThis.Function = blockedFunction;
      try {
        const handler = createExternalCompositionHandler({ secret: TEST_SECRET });

        const invalidBody = JSON.stringify([]);
        const invalidRes = await handler.fetch(
          new Request('https://composition.example.com/compose', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [SIGNATURE_HEADER_NAME]: await signHivePayload(invalidBody, TEST_SECRET),
            },
            body: invalidBody,
          }),
        );
        expect(invalidRes.status).toBe(400);
        const invalidJson = (await invalidRes.json()) as CompositionFailure;
        expect(invalidJson.type).toBe('failure');
        expect(invalidJson.result.errors[0].source).toBe('composition');

        const validBody = JSON.stringify([
          {
            name: 'users',
            url: 'https://users.example.com',
            sdl: RAW_CONNECTORS_USERS_SDL,
          },
        ]);
        const validRes = await handler.fetch(
          new Request('https://composition.example.com/compose', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [SIGNATURE_HEADER_NAME]: await signHivePayload(validBody, TEST_SECRET),
            },
            body: validBody,
          }),
        );
        expect(validRes.status).toBe(200);
        const validJson = (await validRes.json()) as CompositionSuccess;
        expect(validJson.type).toBe('success');
      } finally {
        globalThis.Function = originalFunction;
      }
    });
  });

  describe('Node HTTP server', () => {
    let server: Server | undefined;
    let baseUrl: string;

    beforeAll(async () => {
      const started = await startServer();
      server = started.server;
      baseUrl = started.baseUrl;
    });

    afterAll(async () => {
      await stopServer(server);
    });

    it('responds to GET and HEAD /health', async () => {
      const getRes = await fetch(`${baseUrl}/health`);
      expect(getRes.status).toBe(200);
      expect(await getRes.json()).toEqual({ status: 'ok' });

      const headRes = await fetch(`${baseUrl}/health`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe('');
    });

    it('returns 404 for unknown paths and 405 for unsupported methods', async () => {
      const notFound = await fetch(`${baseUrl}/unknown`);
      expect(notFound.status).toBe(404);

      const wrongMethod = await fetch(`${baseUrl}/compose`, { method: 'GET' });
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get('allow')).toBe('POST');
    });

    it('rejects missing, invalid, and mismatched-whitespace signatures on POST /compose', async () => {
      const compactBody = JSON.stringify([
        { name: 'users', sdl: RAW_CONNECTORS_USERS_SDL, url: 'https://users.example.com' },
      ]);

      const missingRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: compactBody,
      });
      expect(missingRes.status).toBe(401);
      expect(await missingRes.text()).toContain(SIGNATURE_HEADER_NAME);

      const badSigRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(compactBody, 'wrong-secret'),
        },
        body: compactBody,
      });
      expect(badSigRes.status).toBe(401);
      expect(await badSigRes.text()).toBe('ERR_INVALID_SIGNATURE');

      // Signature computed over compact JSON must fail when whitespace differs,
      // proving verification runs over the exact raw request body before parsing.
      const prettyBody = JSON.stringify(JSON.parse(compactBody), null, 2);
      const whitespaceMismatchRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(compactBody, TEST_SECRET),
        },
        body: prettyBody,
      });
      expect(whitespaceMismatchRes.status).toBe(401);
      expect(await whitespaceMismatchRes.text()).toBe('ERR_INVALID_SIGNATURE');

      const emptyBodyRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload('', TEST_SECRET),
        },
        body: '',
      });
      expect(emptyBodyRes.status).toBe(400);
      expect(await emptyBodyRes.text()).toBe('ERR_EMPTY_BODY');
    });

    it('returns 400 with failure shape for invalid JSON or non-array payloads', async () => {
      const malformedBody = '{not valid json';
      const malformedRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(malformedBody, TEST_SECRET),
        },
        body: malformedBody,
      });
      expect(malformedRes.status).toBe(400);
      const malformedJson = (await malformedRes.json()) as CompositionFailure;
      expect(malformedJson.type).toBe('failure');
      expect(malformedJson.result.errors[0].source).toBe('composition');

      const objectBody = JSON.stringify({ subgraphs: [] });
      const objectRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(objectBody, TEST_SECRET),
        },
        body: objectBody,
      });
      expect(objectRes.status).toBe(400);
      const objectJson = (await objectRes.json()) as CompositionFailure;
      expect(objectJson.type).toBe('failure');
      expect(objectJson.result.errors[0].source).toBe('composition');
    });

    it('composes a Connectors v0.4 + Federation v2.14 subgraph with a Federation v2 subgraph over HTTP', async () => {
      const payload = [
        {
          name: 'users',
          url: 'https://users.example.com',
          sdl: RAW_CONNECTORS_USERS_SDL,
        },
        {
          name: 'reviews',
          url: 'https://reviews.example.com/graphql',
          sdl: FEDERATION_REVIEWS_SDL,
        },
      ];
      const rawBody = JSON.stringify(payload, null, 2);

      const response = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(rawBody, TEST_SECRET),
        },
        body: rawBody,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');

      const body = (await response.json()) as CompositionSuccess;
      expect(body.type).toBe('success');
      expect(typeof body.result.supergraph).toBe('string');
      expect(typeof body.result.sdl).toBe('string');

      // Supergraph preserves Connectors execution metadata in finalized join__directive form.
      expect(body.result.supergraph).toContain('https://specs.apollo.dev/join/v0.5');
      expect(body.result.supergraph).toContain('https://specs.apollo.dev/connect/v0.4');
      expect(body.result.supergraph).toContain('name: "source"');
      expect(body.result.supergraph).toContain('https://users.example.com');
      expect(body.result.supergraph).toContain('name: "connect"');
      expect(body.result.supergraph).toContain('/users/{$args.id}');
      expect(body.result.supergraph).not.toContain('directive @connect');
      expect(body.result.supergraph).not.toContain('@extraSchemaDefinitionDirective');

      // Public API SDL is valid GraphQL and strips all supergraph and Connectors directives.
      const publicDoc = parse(body.result.sdl);
      expect(validateSDL(publicDoc)).toEqual([]);
      expect(body.result.sdl).toContain('user(id: ID!): User');
      expect(body.result.sdl).toContain('reviews: [Review!]!');
      expect(body.result.sdl).not.toContain('@join__');
      expect(body.result.sdl).not.toContain('@connect');
      expect(body.result.sdl).not.toContain('@source');
      expect(body.result.sdl).not.toContain('@link');
    });

    it('matches Mesh compose output for mesh-compose --subgraph annotated Connectors SDL', async () => {
      const connectorsSchema = buildSchema(/* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
          @source(name: "usersApi", http: { baseURL: "https://users.example.com" }) {
          query: Query
        }
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        directive @connect(
          source: String
          http: ConnectHTTP
          selection: String!
          entity: Boolean
        ) repeatable on FIELD_DEFINITION | OBJECT
        input ConnectHTTP {
          GET: String
        }
        input SourceHTTP {
          baseURL: String!
        }
        type Query {
          user(id: ID!): User
            @connect(source: "usersApi", http: { GET: "/users/{$args.id}" }, selection: "id name")
        }
        type User {
          id: ID!
          name: String
        }
      `);

      const [annotatedUsers] = getAnnotatedSubgraphs(
        [{ name: 'users', schema: connectorsSchema }],
        { alwaysAddTransportDirective: true },
      );
      const usersSubgraphSdl = print(annotatedUsers.typeDefs);

      const directResult = composeAnnotatedSubgraphs([
        {
          name: 'users',
          url: 'https://users.example.com',
          typeDefs: parse(usersSubgraphSdl, { noLocation: true }),
        },
        {
          name: 'reviews',
          url: 'https://reviews.example.com/graphql',
          typeDefs: parse(FEDERATION_REVIEWS_SDL, { noLocation: true }),
        },
      ]);

      const rawBody = JSON.stringify([
        { name: 'users', url: 'https://users.example.com', sdl: usersSubgraphSdl },
        {
          name: 'reviews',
          url: 'https://reviews.example.com/graphql',
          sdl: FEDERATION_REVIEWS_SDL,
        },
      ]);

      const response = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(rawBody, TEST_SECRET),
        },
        body: rawBody,
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as CompositionSuccess;
      expect(body.type).toBe('success');
      expect(body.result.supergraph).toBe(directResult.supergraphSdl);
      expect(validateSDL(parse(body.result.sdl))).toEqual([]);
    });

    it('returns Hive failure response shape for composition errors and invalid SDL', async () => {
      const conflictingPayload = JSON.stringify([
        {
          name: 'a',
          url: 'https://a.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key"])
            type Query {
              product(id: ID!): Product
            }
            type Product @key(fields: "id") {
              id: ID!
              price: Int!
            }
          `,
        },
        {
          name: 'b',
          url: 'https://b.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key"])
            type Product @key(fields: "id") {
              id: ID!
              price: String!
            }
          `,
        },
      ]);

      const conflictRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(conflictingPayload, TEST_SECRET),
        },
        body: conflictingPayload,
      });

      expect(conflictRes.status).toBe(200);
      const conflictJson = (await conflictRes.json()) as CompositionFailure;
      expect(conflictJson.type).toBe('failure');
      expect(conflictJson.result.errors.length).toBeGreaterThan(0);
      for (const err of conflictJson.result.errors) {
        expect(typeof err.message).toBe('string');
        expect(err.message.length).toBeGreaterThan(0);
        expect(err.source).toBe('composition');
      }

      const syntaxPayload = JSON.stringify([
        {
          name: 'broken',
          url: 'https://broken.example.com/graphql',
          sdl: 'type Query { broken(',
        },
      ]);

      const syntaxRes = await fetch(`${baseUrl}/compose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER_NAME]: await signHivePayload(syntaxPayload, TEST_SECRET),
        },
        body: syntaxPayload,
      });

      expect(syntaxRes.status).toBe(200);
      const syntaxJson = (await syntaxRes.json()) as CompositionFailure;
      expect(syntaxJson.type).toBe('failure');
      expect(syntaxJson.result.errors[0].source).toBe('graphql');
      expect(syntaxJson.result.errors[0].message).toContain('broken');
    });

    it('preserves Mesh @transport in supergraph while stripping it from public SDL', () => {
      const sqlSchema = buildSchema(/* GraphQL */ `
        schema
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @transport(subgraph: "geo", kind: "sql", location: "postgres://localhost/db") {
          query: Query
        }
        scalar TransportOptions
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @transport(
          subgraph: String!
          kind: String!
          location: String
          headers: [[String]]
          options: TransportOptions
        ) repeatable on SCHEMA
        type Query {
          city(id: ID!): City
        }
        type City {
          id: ID!
          name: String!
        }
      `);

      const [annotatedGeo] = getAnnotatedSubgraphs([{ name: 'geo', schema: sqlSchema }], {
        alwaysAddTransportDirective: true,
      });

      const result = composeSubgraphsForHive([
        {
          name: 'geo',
          url: 'postgres://localhost/db',
          sdl: print(annotatedGeo.typeDefs),
        },
      ]);

      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('name: "transport"');
      expect(result.result.supergraph).toContain('kind: "sql"');
      expect(result.result.sdl).not.toContain('@transport');
      expect(result.result.sdl).not.toContain('TransportOptions');
      expect(result.result.sdl).toContain('city(id: ID!): City');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('rejects requests exceeding maxBodyBytes with 413', async () => {
      const smallServer = await startServer({ maxBodyBytes: 64 });
      try {
        const bigBody = JSON.stringify([
          { name: 'users', sdl: 'type Query { hello: String }', padding: 'x'.repeat(200) },
        ]);
        const res = await fetch(`${smallServer.baseUrl}/compose`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SIGNATURE_HEADER_NAME]: await signHivePayload(bigBody, TEST_SECRET),
          },
          body: bigBody,
        });
        expect(res.status).toBe(413);
      } finally {
        await stopServer(smallServer.server);
      }
    });
  });

  describe('edge cases and review regressions', () => {
    it('rejects invalid programmatic maxBodyBytes values', () => {
      for (const bad of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        0,
        -1,
        1.5,
      ]) {
        expect(() =>
          createExternalCompositionHandler({ secret: TEST_SECRET, maxBodyBytes: bad }),
        ).toThrow(/maxBodyBytes/);
      }
    });

    it('handles schema directives named after Object.prototype keys cleanly in schema collection', () => {
      const result = composeSubgraphsForHive([
        {
          name: 'proto',
          url: 'https://proto.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema @constructor(label: "test")
            directive @constructor(label: String) on SCHEMA
            type Query {
              ok: Boolean
            }
          `,
        },
      ]);
      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('@constructor(label: "test")');
      expect(result.result.supergraph).toContain('directive @constructor(label: String) on SCHEMA');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('canonicalizes aliased Connectors @connect imports alongside aliased @source', () => {
      const aliasedConnectSdl = /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(
            url: "https://specs.apollo.dev/connect/v0.4"
            import: [{ name: "@connect", as: "@apiConnect" }, { name: "@source", as: "@apiSource" }]
          )
          @apiSource(name: "usersApi", http: { baseURL: "https://users.example.com" })

        type Query {
          user(id: ID!): User
            @apiConnect(
              source: "usersApi"
              http: { GET: "/users/{$args.id}" }
              selection: "id name"
              entity: true
            )
        }

        type User @key(fields: "id") {
          id: ID!
          name: String
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'users', url: null, sdl: aliasedConnectSdl },
      ]);
      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('name: "source"');
      expect(result.result.supergraph).toContain('name: "connect"');
      expect(result.result.supergraph).toContain('/users/{$args.id}');
      expect(result.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://users.example.com")',
      );
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('resolves aliased Connectors @source imports into canonical join__directive source metadata', () => {
      const aliasedConnectorsSdl = /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(
            url: "https://specs.apollo.dev/connect/v0.4"
            import: ["@connect", { name: "@source", as: "@apiSource" }]
          )
          @apiSource(name: "usersApi", http: { baseURL: "https://users.example.com" })

        type Query {
          user(id: ID!): User
            @connect(
              source: "usersApi"
              http: { GET: "/users/{$args.id}" }
              selection: "id name"
              entity: true
            )
        }

        type User @key(fields: "id") {
          id: ID!
          name: String
        }
      `;

      const result = composeSubgraphsForHive([
        {
          name: 'users',
          url: null,
          sdl: aliasedConnectorsSdl,
        },
      ]);

      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('name: "source"');
      expect(result.result.supergraph).toContain('https://users.example.com');
      expect(result.result.supergraph).toContain('name: "connect"');
      expect(result.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://users.example.com")',
      );
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('infers join URL from annotated Mesh subgraph SDL when Hive sends url: null', () => {
      const connectorsSchema = buildSchema(/* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
          @source(name: "usersApi", http: { baseURL: "https://users.example.com" }) {
          query: Query
        }
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        directive @connect(
          source: String
          http: ConnectHTTP
          selection: String!
          entity: Boolean
        ) repeatable on FIELD_DEFINITION | OBJECT
        input ConnectHTTP {
          GET: String
        }
        input SourceHTTP {
          baseURL: String!
        }
        type Query {
          user(id: ID!): User
            @connect(source: "usersApi", http: { GET: "/users/{$args.id}" }, selection: "id name")
        }
        type User {
          id: ID!
          name: String
        }
      `);

      const [annotatedUsers] = getAnnotatedSubgraphs(
        [{ name: 'users', schema: connectorsSchema }],
        { alwaysAddTransportDirective: true },
      );
      const usersSubgraphSdl = print(annotatedUsers.typeDefs);

      const withoutUrl = composeSubgraphsForHive([
        { name: 'users', url: null, sdl: usersSubgraphSdl },
      ]);
      expect(withoutUrl.type).toBe('success');
      if (withoutUrl.type !== 'success') {
        return;
      }
      expect(withoutUrl.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://users.example.com")',
      );

      // Explicit Hive URL still overrides the inferred fallback.
      const withExplicitUrl = composeSubgraphsForHive([
        { name: 'users', url: 'https://override.example.com', sdl: usersSubgraphSdl },
      ]);
      expect(withExplicitUrl.type).toBe('success');
      if (withExplicitUrl.type !== 'success') {
        return;
      }
      expect(withExplicitUrl.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://override.example.com")',
      );
    });

    it('emits @composeDirective under its aliased local name when imported with an alias', () => {
      const aliasedComposeSdl = /* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.6"
            import: ["@key", { name: "@composeDirective", as: "@compose" }]
          )
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @transport(subgraph: "geo", kind: "sql", location: "postgres://localhost/db")

        scalar TransportOptions
        directive @transport(
          subgraph: String!
          kind: String!
          location: String
          headers: [[String]]
          options: TransportOptions
        ) repeatable on SCHEMA

        type Query {
          city(id: ID!): City
        }

        type City @key(fields: "id") {
          id: ID!
          name: String!
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'geo', url: 'postgres://localhost/db', sdl: aliasedComposeSdl },
      ]);
      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('name: "transport"');
      expect(result.result.supergraph).toContain('kind: "sql"');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('strips @httpOperation and its definition from the public SDL', () => {
      const httpOperationSdl = /* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/link/v1.0")
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@httpOperation"])
          @composeDirective(name: "@httpOperation") {
          query: Query
        }

        scalar ObjMap

        enum HTTPMethod {
          GET
          POST
        }

        directive @httpOperation(
          subgraph: String
          path: String
          httpMethod: HTTPMethod
          operationSpecificHeaders: ObjMap
        ) repeatable on FIELD_DEFINITION

        type Query {
          breweries: [String] @httpOperation(subgraph: "b", path: "/breweries", httpMethod: GET)
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'breweries', url: 'https://breweries.example.com/api', sdl: httpOperationSdl },
      ]);

      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.sdl).not.toContain('httpOperation');
      expect(result.result.sdl).toContain('breweries: [String]');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('rejects the removed packed @extraSchemaDefinitionDirective input instead of composing without a URL', () => {
      const packedSdl = /* GraphQL */ `
        schema @link(url: "https://specs.apollo.dev/link/v1.0") {
          query: Query
        }

        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @extraSchemaDefinitionDirective(
          directives: _DirectiveExtensions
        ) repeatable on OBJECT
        scalar _DirectiveExtensions

        type Query
          @extraSchemaDefinitionDirective(
            directives: {
              transport: [{ subgraph: "geo", kind: "http", location: "http://geo:4000/graphql" }]
            }
          ) {
          city: String
        }
      `;

      const result = composeSubgraphsForHive([{ name: 'geo', sdl: packedSdl }]);

      expect(result.type).toBe('failure');
      if (result.type !== 'failure') {
        return;
      }
      expect(result.result.errors).toHaveLength(1);
      expect(result.result.errors[0].source).toBe('composition');
      expect(result.result.errors[0].message).toContain('@extraSchemaDefinitionDirective');
      expect(result.result.errors[0].message).toContain('in-memory schema directive path');
    });

    it('rejects raw Mesh @transport with a non-string kind', () => {
      const badKindSdl = /* GraphQL */ `
        schema
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @transport(subgraph: "users", kind: 42, location: "http://localhost:4001/graphql") {
          query: Query
        }

        scalar TransportOptions

        directive @transport(
          subgraph: String!
          kind: String!
          location: String
          options: TransportOptions
        ) repeatable on SCHEMA

        type Query {
          me: String
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'users', url: 'http://localhost:4001/graphql', sdl: badKindSdl },
      ]);

      expect(result.type).toBe('failure');
      if (result.type !== 'failure') {
        return;
      }
      expect(result.result.errors).toHaveLength(1);
      expect(result.result.errors[0].message).toContain(
        '@transport.kind must be a string (subgraph: users, directive: @transport)',
      );
    });

    it('rejects a non-repeatable custom SCHEMA directive applied by two subgraphs', () => {
      const subgraphSdl = (owner: string) => /* GraphQL */ `
        schema @customMeta(owner: "${owner}") {
          query: Query
        }

        directive @customMeta(owner: String!) on SCHEMA

        type Query {
          ${owner}Ok: Boolean
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'a', url: 'http://a/graphql', sdl: subgraphSdl('a') },
        { name: 'b', url: 'http://b/graphql', sdl: subgraphSdl('b') },
      ]);

      expect(result.type).toBe('failure');
      if (result.type !== 'failure') {
        return;
      }
      expect(result.result.errors[0].message).toContain(
        'Directive "@customMeta" is not repeatable',
      );
    });

    it('preserves unrelated public executable @transport directives in public SDL', () => {
      const plainFedWithPublicTransport = /* GraphQL */ `
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key"])

        directive @transport(mode: String!) on FIELD

        type Query {
          shipment(id: ID!): Shipment
        }

        type Shipment @key(fields: "id") {
          id: ID!
          status: String!
        }
      `;

      const result = composeSubgraphsForHive([
        {
          name: 'shipping',
          url: 'https://shipping.example.com/graphql',
          sdl: plainFedWithPublicTransport,
        },
      ]);

      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.sdl).toContain('directive @transport(mode: String!) on FIELD');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('prefers Connectors @source baseURL over @transport location when Hive omits url', () => {
      const sdl = /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @transport(
            subgraph: "users"
            kind: "connect"
            location: "https://transport.example.com"
            options: { timeout: 5000 }
          )
          @source(name: "usersApi", http: { baseURL: "https://source.example.com" })

        scalar TransportOptions
        directive @transport(
          subgraph: String!
          kind: String!
          location: String
          headers: [[String]]
          options: TransportOptions
        ) repeatable on SCHEMA

        type Query {
          user(id: ID!): User
            @connect(
              source: "usersApi"
              http: { GET: "/users/{$args.id}" }
              selection: "id name"
              entity: true
            )
        }

        type User @key(fields: "id") {
          id: ID!
          name: String
        }
      `;

      const withoutUrl = composeSubgraphsForHive([{ name: 'users', url: null, sdl }]);
      expect(withoutUrl.type).toBe('success');
      if (withoutUrl.type !== 'success') {
        return;
      }
      expect(withoutUrl.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://source.example.com")',
      );

      const withExplicitUrl = composeSubgraphsForHive([
        { name: 'users', url: 'https://hive.example.com', sdl },
      ]);
      expect(withExplicitUrl.type).toBe('success');
      if (withExplicitUrl.type !== 'success') {
        return;
      }
      expect(withExplicitUrl.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://hive.example.com")',
      );
    });

    it('prefers an imported Connectors @source alias over a preceding unlinked local @source when inferring join URL', () => {
      const sdl = /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
          @link(
            url: "https://specs.apollo.dev/connect/v0.4"
            import: ["@connect", { name: "@source", as: "@apiSource" }]
          )
          @source(name: "local", http: { baseURL: "https://wrong.example.com" })
          @apiSource(name: "usersApi", http: { baseURL: "https://right.example.com" })

        input LocalHttp {
          baseURL: String!
        }

        directive @source(name: String!, http: LocalHttp!) on SCHEMA

        type Query {
          user(id: ID!): User
            @connect(
              source: "usersApi"
              http: { GET: "/users/{$args.id}" }
              selection: "id name"
              entity: true
            )
        }

        type User @key(fields: "id") {
          id: ID!
          name: String
        }
      `;

      const result = composeSubgraphsForHive([{ name: 'users', url: null, sdl }]);
      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain(
        '@join__graph(name: "users", url: "https://right.example.com")',
      );
      expect(result.result.supergraph).not.toContain(
        '@join__graph(name: "users", url: "https://wrong.example.com")',
      );
    });

    it('leaves unrecognized schema directives visible so Guild rejects unknown directives', () => {
      const result = composeSubgraphsForHive([
        {
          name: 'invalid',
          url: 'https://invalid.example.com/graphql',
          sdl: /* GraphQL */ `
            schema @missing {
              query: Query
            }
            type Query {
              ok: Boolean
            }
          `,
        },
      ]);

      expect(result.type).toBe('failure');
      if (result.type !== 'failure') {
        return;
      }
      expect(result.result.errors.some(e => e.message.includes('missing'))).toBe(true);
      expect(result.result.errors.every(e => e.source === 'graphql')).toBe(true);
    });

    it('updates an existing Mesh core @link on a later extend schema without duplicating it', () => {
      const splitSchemaSdl = /* GraphQL */ `
        schema {
          query: Query
        }

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @transport(subgraph: "geo", kind: "sql", location: "postgres://localhost/db")

        scalar TransportOptions
        directive @transport(
          subgraph: String!
          kind: String!
          location: String
          headers: [[String]]
          options: TransportOptions
        ) repeatable on SCHEMA

        type Query {
          city(id: ID!): City
        }

        type City @key(fields: "id") {
          id: ID!
          name: String!
        }
      `;

      const result = composeSubgraphsForHive([
        { name: 'geo', url: 'postgres://localhost/db', sdl: splitSchemaSdl },
      ]);
      expect(result.type).toBe('success');
      if (result.type !== 'success') {
        return;
      }
      expect(result.result.supergraph).toContain('name: "transport"');
      expect(result.result.supergraph).toContain('kind: "sql"');
      expect(validateSDL(parse(result.result.sdl))).toEqual([]);
    });

    it('preserves public @transport definition and field applications even when Mesh transport metadata is also present', () => {
      const mixedSupergraph = /* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/link/v1.0")
          @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          @join__directive(
            graphs: [GEO]
            name: "transport"
            args: { kind: "sql", location: "postgres://localhost/db" }
          ) {
          query: Query
        }

        directive @join__graph(name: String!, url: String!) on ENUM_VALUE
        directive @join__type(graph: join__Graph!) repeatable on OBJECT
        directive @join__directive(
          graphs: [join__Graph!]
          name: String!
          args: join__DirectiveArguments
        ) repeatable on SCHEMA
        scalar join__DirectiveArguments
        directive @link(
          url: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA
        scalar link__Import
        enum link__Purpose {
          SECURITY
          EXECUTION
        }
        enum join__Graph {
          GEO @join__graph(name: "geo", url: "postgres://localhost/db")
          SHIPPING @join__graph(name: "shipping", url: "https://shipping.example.com/graphql")
        }

        directive @transport(mode: String!) on FIELD | FIELD_DEFINITION

        type Query @join__type(graph: GEO) @join__type(graph: SHIPPING) {
          ok: Boolean @transport(mode: "fast")
        }
      `;

      const publicSdl = extractPublicSdl(mixedSupergraph);
      expect(publicSdl).toContain(
        'directive @transport(mode: String!) on FIELD | FIELD_DEFINITION',
      );
      expect(publicSdl).toContain('ok: Boolean @transport(mode: "fast")');
      expect(validateSDL(parse(publicSdl))).toEqual([]);
    });

    it('preserves a public directive matching an aliased Mesh @transport import while stripping @httpOperation', () => {
      const aliasedMixedSupergraph = /* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/link/v1.0")
          @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
          @link(
            url: "https://specs.graphql-mesh.dev/core/v0.1"
            import: [{ name: "@transport", as: "@meshTransport" }, "@httpOperation"]
          )
          @join__directive(
            graphs: [GEO]
            name: "transport"
            args: { kind: "sql", location: "postgres://localhost/db" }
          ) {
          query: Query
        }

        directive @join__graph(name: String!, url: String!) on ENUM_VALUE
        directive @join__type(graph: join__Graph!) repeatable on OBJECT
        directive @join__directive(
          graphs: [join__Graph!]
          name: String!
          args: join__DirectiveArguments
        ) repeatable on SCHEMA
        scalar join__DirectiveArguments
        directive @link(
          url: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA
        scalar link__Import
        enum link__Purpose {
          SECURITY
          EXECUTION
        }
        enum join__Graph {
          GEO @join__graph(name: "geo", url: "postgres://localhost/db")
          SHIPPING @join__graph(name: "shipping", url: "https://shipping.example.com/graphql")
        }

        directive @meshTransport(mode: String!) on FIELD_DEFINITION
        directive @httpOperation(path: String) on FIELD_DEFINITION

        type Query @join__type(graph: GEO) @join__type(graph: SHIPPING) {
          ok: Boolean @meshTransport(mode: "fast")
          legacy: String @httpOperation(path: "/legacy")
        }
      `;

      const publicSdl = extractPublicSdl(aliasedMixedSupergraph);
      expect(publicSdl).toContain('directive @meshTransport(mode: String!) on FIELD_DEFINITION');
      expect(publicSdl).toContain('ok: Boolean @meshTransport(mode: "fast")');
      expect(publicSdl).not.toContain('httpOperation');
      expect(publicSdl).toContain('legacy: String');
      expect(validateSDL(parse(publicSdl))).toEqual([]);
    });

    it('runs shared Mesh directive, Federation @lookup, and supergraph @merge/@resolveTo validation', () => {
      const unsupportedSpec = composeSubgraphsForHive([
        {
          name: 'geo',
          url: 'https://geo.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema
              @link(url: "https://specs.graphql-mesh.dev/core/v9.9", import: ["@transport"])
            type Query {
              ok: Boolean
            }
          `,
        },
      ]);
      expect(unsupportedSpec.type).toBe('failure');
      if (unsupportedSpec.type === 'failure') {
        expect(unsupportedSpec.result.errors[0].source).toBe('composition');
        expect(unsupportedSpec.result.errors[0].message).toContain('unsupported Mesh spec');
      }

      const badLookup = composeSubgraphsForHive([
        {
          name: 'products',
          url: 'https://products.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema
              @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
              @link(
                url: "https://graphql.github.io/graphql-federation-spec/v0.0"
                import: ["@lookup"]
              )
            directive @lookup on FIELD_DEFINITION
            extend type Query {
              products(id: ID!): [Product] @lookup
            }
            type Product @key(fields: "id") {
              id: ID!
            }
          `,
        },
      ]);
      expect(badLookup.type).toBe('failure');
      if (badLookup.type === 'failure') {
        expect(badLookup.result.errors[0].source).toBe('composition');
        expect(badLookup.result.errors[0].message).toContain('not a list');
      }

      const badMerge = composeSubgraphsForHive([
        {
          name: 'products',
          url: 'https://products.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema
              @link(
                url: "https://specs.apollo.dev/federation/v2.6"
                import: ["@key", "@composeDirective"]
              )
              @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
              @composeDirective(name: "@merge")
            directive @merge(
              subgraph: String
              keyField: String
              keyArg: String
            ) repeatable on FIELD_DEFINITION
            type Query {
              product(id: ID!): Product
                @merge(subgraph: "products", keyField: "id", keyArg: "missing")
            }
            type Product @key(fields: "id") {
              id: ID!
            }
          `,
        },
      ]);
      expect(badMerge.type).toBe('failure');
      if (badMerge.type === 'failure') {
        expect(badMerge.result.errors[0].source).toBe('composition');
        expect(badMerge.result.errors[0].message).toContain('references unknown argument missing');
      }

      const badResolveTo = composeSubgraphsForHive([
        {
          name: 'books',
          url: 'https://books.example.com/graphql',
          sdl: /* GraphQL */ `
            extend schema
              @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
              @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
              @composeDirective(name: "@resolveTo")
            directive @resolveTo(
              sourceName: String
              sourceTypeName: String
              sourceFieldName: String
              keyField: String
              keysArg: String
            ) on FIELD_DEFINITION
            type Query {
              books: [Book]
            }
            type Book {
              authorId: ID!
              author: String
                @resolveTo(
                  sourceName: "books"
                  sourceTypeName: "Query"
                  sourceFieldName: "books"
                  keyField: "authorId"
                )
            }
          `,
        },
      ]);
      expect(badResolveTo.type).toBe('failure');
      if (badResolveTo.type === 'failure') {
        expect(badResolveTo.result.errors[0].source).toBe('composition');
        expect(badResolveTo.result.errors[0].message).toContain(
          'specifies a batch join key without keysArg',
        );
      }
    });
  });
});
