import type { ExecutionResult } from 'graphql';
import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { createGatewayRuntime, useCustomFetch } from '@graphql-hive/gateway-runtime';
import { getUnifiedGraphGracefully } from '@graphql-mesh/fusion-composition';
import type { KeyValueCache } from '@graphql-mesh/types';
import useMeshResponseCache, {
  invalidateResponseCacheByTags,
  matchMeshSchemaSelector,
} from '../src/index';

function createMemoryCache(): KeyValueCache {
  const map = new Map<string, unknown>();
  return {
    get(key) {
      return map.get(key) as any;
    },
    set(key, value) {
      map.set(key, value);
    },
    delete(key) {
      return map.delete(key);
    },
    getKeysByPrefix(prefix) {
      return [...map.keys()].filter(key => key.startsWith(prefix));
    },
  };
}

describe('response-cache sessionId headers', () => {
  it('uses Fetch Request headers in sessionId so different sessions do not share cache', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          sessionId: '{context.headers.test}',
        }),
      ],
    });

    async function query(testHeader: string) {
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          test: testHeader,
        },
        body: JSON.stringify({
          query: /* GraphQL */ `
            query {
              greeting
            }
          `,
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    // First request for session "a" — miss, then write
    await expect(query('a')).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });

    // Same session — hit
    await expect(query('a')).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          hit: true,
        },
      },
    });

    // Different session "b" — must not hit "a"'s entry (reproduces #5102)
    await expect(query('b')).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });

    // Session "b" again — hit
    await expect(query('b')).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          hit: true,
        },
      },
    });
  });

  it('evaluates enabled `if` against Request headers', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          if: 'context.headers["x-cache"] == "1"',
        }),
      ],
    });

    async function query(cacheHeader?: string) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (cacheHeader != null) {
        headers['x-cache'] = cacheHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: /* GraphQL */ `
            query {
              greeting
            }
          `,
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    // Caching disabled without header
    const disabled = await query();
    expect(disabled.extensions?.responseCache).toBeUndefined();

    // Caching enabled with header
    await expect(query('1')).resolves.toMatchObject({
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });
    await expect(query('1')).resolves.toMatchObject({
      extensions: {
        responseCache: {
          hit: true,
        },
      },
    });
  });

  it('uses Fetch Request headers in cacheKey independently of sessionId', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          sessionId: 'shared',
          cacheKey: '{context.headers.test}',
        }),
      ],
    });

    async function query(testHeader: string) {
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          test: testHeader,
        },
        body: JSON.stringify({
          query: /* GraphQL */ `
            query {
              greeting
            }
          `,
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    await expect(query('a')).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });
    await expect(query('a')).resolves.toMatchObject({
      extensions: {
        responseCache: {
          hit: true,
        },
      },
    });
    await expect(query('b')).resolves.toMatchObject({
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });
    await expect(query('b')).resolves.toMatchObject({
      extensions: {
        responseCache: {
          hit: true,
        },
      },
    });
  });
});

describe('matchMeshSchemaSelector', () => {
  it('matches Query.* against Spec field coordinates', () => {
    expect(matchMeshSchemaSelector('Query.*', 'Query.greeting')).toBe(true);
    expect(matchMeshSchemaSelector('Query.*', 'Query.withTTL')).toBe(true);
    expect(matchMeshSchemaSelector('Query.*', 'Mutation.greeting')).toBe(false);
    expect(matchMeshSchemaSelector('Query.greeting', 'Query.greeting')).toBe(true);
    expect(matchMeshSchemaSelector('Query.greeting', 'Query.other')).toBe(false);
  });
});

describe('response-cache Schema Coordinates', () => {
  it('applies Spec Type.field TTL', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          includeExtensionMetadata: true,
          sessionId: 'spec-coord',
          ttlPerCoordinate: [{ coordinate: 'Query.greeting', ttl: 99_000 }],
        }),
      ],
    });

    const res = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: /* GraphQL */ `
          query {
            greeting
          }
        `,
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    console.log(JSON.stringify(json, null, 2));
    expect(json).toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
          ttl: 99_000,
        },
      },
    });
  });

  it('applies Query.* selector TTL when the operation selects a Query field', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          includeExtensionMetadata: true,
          sessionId: 'selector',
          ttlPerCoordinate: [{ coordinate: 'Query.*', ttl: 12_345 }],
        }),
      ],
    });

    const res = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: /* GraphQL */ `
          query {
            greeting
          }
        `,
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
          ttl: 12_345,
        },
      },
    });
  });

  it('ignores other operations in the document when matching selectors', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
          secretValue: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
          secretValue: () => 'secret',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          includeExtensionMetadata: true,
          sessionId: 'op-name',
          // Only B matches this selector. A must still cache (default infinite TTL).
          ttlPerCoordinate: [{ coordinate: 'Query.secret*', ttl: 0 }],
        }),
      ],
    });

    const res = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationName: 'A',
        query: /* GraphQL */ `
          query A {
            greeting
          }
          query B {
            secretValue
          }
        `,
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
        },
      },
    });
  });

  it('keeps exact zero TTL when global is also 0 and a selector matches', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          includeExtensionMetadata: true,
          sessionId: 'exact-zero',
          ttl: 0,
          ttlPerCoordinate: [
            { coordinate: 'Query.greeting', ttl: 0 },
            { coordinate: 'Query.*', ttl: 12_345 },
          ],
        }),
      ],
    });

    const res = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: /* GraphQL */ `
          query {
            greeting
          }
        `,
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: false,
          hit: false,
        },
      },
    });
  });

  it('lets selector TTL override a global ttl of 0', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          greeting: String!
        }
      `,
      resolvers: {
        Query: {
          greeting: () => 'hello',
        },
      },
    });
    await using upstreamServer = createYoga({
      schema: upstreamSchema,
    });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          includeExtensionMetadata: true,
          sessionId: 'global-zero',
          ttl: 0,
          ttlPerCoordinate: [{ coordinate: 'Query.*', ttl: 12_345 }],
        }),
      ],
    });

    const res = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: /* GraphQL */ `
          query {
            greeting
          }
        `,
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      data: { greeting: 'hello' },
      extensions: {
        responseCache: {
          didCache: true,
          hit: false,
          ttl: 12_345,
        },
      },
    });
  });
});

describe('@cacheControl scope and abstract type locations', () => {
  function createCacheControlSubgraph() {
    return createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import

        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Media @cacheControl(maxAge: 15) {
          id: ID!
          title: String!
          internalNote: String @cacheControl(maxAge: 7, scope: PRIVATE)
        }

        interface PrivateMedia @cacheControl(scope: PRIVATE) {
          id: ID!
          title: String!
        }

        interface LiveMedia @cacheControl(maxAge: 0) {
          id: ID!
          title: String!
        }

        union SearchResult @cacheControl(maxAge: 25) = PlainBook | Author
        union PrivateResult @cacheControl(scope: PRIVATE) = PlainBook | Author
        union LiveResult @cacheControl(maxAge: 0) = PlainBook | Author

        type PlainBook implements Media & PrivateMedia & LiveMedia {
          id: ID!
          title: String!
          internalNote: String
        }

        type ShortTtlBook implements Media @cacheControl(maxAge: 5) {
          id: ID!
          title: String!
          internalNote: String
        }

        type Author @cacheControl(maxAge: 40) {
          id: ID!
          name: String!
        }

        type Product {
          id: ID!
          name: String!
          costPrice: Int! @cacheControl(scope: PRIVATE)
          secretBox: SecretBox
        }

        type SecretBox @cacheControl(scope: PRIVATE) {
          id: ID!
          code: String!
        }

        type Query {
          product: Product
          nullSecretProduct: Product
          privateField: String @cacheControl(scope: PRIVATE)
          mediaPlain: Media
          mediaShort: Media
          privateMedia: PrivateMedia
          liveMedia: LiveMedia
          search: SearchResult
          nullSearch: SearchResult
          privateSearch: PrivateResult
          liveSearch: LiveResult
        }
      `,
      resolvers: {
        Query: {
          product: () => ({
            id: 'p1',
            name: 'Widget',
            costPrice: 99,
            secretBox: { id: 's1', code: 'XYZ' },
          }),
          nullSecretProduct: () => ({
            id: 'p2',
            name: 'EmptyBox',
            costPrice: 10,
            secretBox: null,
          }),
          privateField: () => 'shh',
          mediaPlain: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Plain',
            internalNote: 'confidential',
          }),
          mediaShort: () => ({
            __typename: 'ShortTtlBook',
            id: 'b2',
            title: 'Short',
            internalNote: 'confidential',
          }),
          privateMedia: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Plain',
            internalNote: 'confidential',
          }),
          liveMedia: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Live',
            internalNote: 'confidential',
          }),
          search: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Plain',
            internalNote: 'confidential',
          }),
          nullSearch: () => null,
          privateSearch: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Plain',
            internalNote: 'confidential',
          }),
          liveSearch: () => ({
            __typename: 'PlainBook',
            id: 'b1',
            title: 'Live',
            internalNote: 'confidential',
          }),
        },
        Media: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        PrivateMedia: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        LiveMedia: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        SearchResult: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        PrivateResult: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        LiveResult: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
  }

  it('does not cache aliased PRIVATE fields without a session, but caches per session when present', async () => {
    const upstreamSchema = createCacheControlSubgraph();
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 120_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });

    async function exec(
      body: { query: string; operationName?: string; variables?: Record<string, unknown> },
      sessionHeader?: string,
    ) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return {
        res,
        json: (await res.json()) as ExecutionResult,
      };
    }

    // Unaliased PRIVATE field without session: never cached
    const unaliased1 = await exec({ query: '{ product { id costPrice } }' });
    expect(unaliased1.json).toMatchObject({
      data: { product: { id: 'p1', costPrice: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    const unaliased2 = await exec({ query: '{ product { id costPrice } }' });
    expect(unaliased2.json).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // Aliased PRIVATE field without session: must NOT be cached or served as a hit
    const aliased1 = await exec({ query: '{ product { id secret: costPrice } }' });
    expect(aliased1.res.headers.get('etag')).toBeNull();
    expect(aliased1.json).toMatchObject({
      data: { product: { id: 'p1', secret: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    const aliased2 = await exec({ query: '{ product { id secret: costPrice } }' });
    expect(aliased2.json).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // Aliased root PRIVATE field without session
    const rootAliased1 = await exec({ query: '{ s: privateField }' });
    expect(rootAliased1.json).toMatchObject({
      data: { s: 'shh' },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    const rootAliased2 = await exec({ query: '{ s: privateField }' });
    expect(rootAliased2.json).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // Named fragment containing an aliased PRIVATE field: blocked in PrivateOp, allowed in PublicOp
    const multiOpDoc = /* GraphQL */ `
      fragment SecretCost on Product {
        hidden: costPrice
      }
      query PublicOp {
        product {
          id
          name
        }
      }
      query PrivateOp {
        product {
          id
          ...SecretCost
        }
      }
    `;
    const privOp = await exec({ query: multiOpDoc, operationName: 'PrivateOp' });
    expect(privOp.json).toMatchObject({
      data: { product: { id: 'p1', hidden: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    const pubOp1 = await exec({ query: multiOpDoc, operationName: 'PublicOp' });
    expect(pubOp1.json).toMatchObject({
      data: { product: { id: 'p1', name: 'Widget' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 120_000 } },
    });
    const pubOp2 = await exec({ query: multiOpDoc, operationName: 'PublicOp' });
    expect(pubOp2.json).toMatchObject({
      extensions: { responseCache: { hit: true } },
    });

    // @skip(if: true) on a PRIVATE field allows caching without session
    const skipped = await exec({
      query: 'query ($hide: Boolean!) { product { id secret: costPrice @skip(if: $hide) } }',
      variables: { hide: true },
    });
    expect(skipped.json).toMatchObject({
      data: { product: { id: 'p1' } },
      extensions: { responseCache: { hit: false, didCache: true } },
    });

    // PRIVATE object type returning null without session: must NOT be cached
    const nullSecret = await exec({ query: '{ nullSecretProduct { id secretBox { id code } } }' });
    expect(nullSecret.json).toMatchObject({
      data: { nullSecretProduct: { id: 'p2', secretBox: null } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // With a session, aliased PRIVATE fields cache per session and never leak across sessions
    const sessA1 = await exec({ query: '{ product { id secret: costPrice } }' }, 'user-a');
    expect(sessA1.json).toMatchObject({
      data: { product: { id: 'p1', secret: 99 } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 120_000 } },
    });
    const sessA2 = await exec({ query: '{ product { id secret: costPrice } }' }, 'user-a');
    expect(sessA2.json).toMatchObject({
      extensions: { responseCache: { hit: true } },
    });
    const sessB1 = await exec({ query: '{ product { id secret: costPrice } }' }, 'user-b');
    expect(sessB1.json).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: true } },
    });
    const anonAfterSess = await exec({ query: '{ product { id secret: costPrice } }' });
    expect(anonAfterSess.json).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
  });

  it('honors programmatic scopePerSchemaCoordinate on aliased fields without a session', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          costPrice: Int!
        }
        type Query {
          product: Product
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: 'p1', costPrice: 42 }),
        },
      },
    });
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph: () =>
        getUnifiedGraphGracefully([
          {
            name: 'upstream',
            schema: upstreamSchema,
            url: 'http://localhost:4001/graphql',
          },
        ]),
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          scopePerSchemaCoordinate: {
            'Product.costPrice': 'PRIVATE',
          },
        }),
      ],
    });

    const query = '{ product { id secret: costPrice } }';
    const res1 = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(await res1.json()).toMatchObject({
      data: { product: { id: 'p1', secret: 42 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    const res2 = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(await res2.json()).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
  });

  it('honors @cacheControl maxAge and scope on INTERFACE and UNION locations', async () => {
    const upstreamSchema = createCacheControlSubgraph();
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 120_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });

    async function exec(query: string, sessionHeader?: string) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    // INTERFACE maxAge with __typename selected (concrete type PlainBook has no @cacheControl)
    await expect(exec('{ mediaPlain { __typename id title } }')).resolves.toMatchObject({
      data: { mediaPlain: { __typename: 'PlainBook', id: 'b1', title: 'Plain' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 15_000 } },
    });

    // INTERFACE maxAge combined with shorter concrete OBJECT maxAge: lowest wins
    await expect(exec('{ mediaShort { __typename id title } }')).resolves.toMatchObject({
      data: { mediaShort: { __typename: 'ShortTtlBook', id: 'b2', title: 'Short' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 5_000 } },
    });

    // INTERFACE scope: PRIVATE with __typename selected
    await expect(exec('{ privateMedia { __typename id title } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(exec('{ privateMedia { __typename id title } }', 'user-1')).resolves.toMatchObject(
      {
        extensions: { responseCache: { hit: false, didCache: true, ttl: 120_000 } },
      },
    );

    // INTERFACE field maxAge + scope: PRIVATE (direct, aliased, and via concrete inline fragment)
    await expect(exec('{ mediaPlain { __typename id internalNote } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(exec('{ mediaPlain { __typename id n: internalNote } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(
      exec('{ mediaPlain { __typename id ... on PlainBook { internalNote } } }'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(
      exec('{ mediaPlain { __typename id ... on PlainBook { internalNote } } }', 'user-1'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: true, ttl: 7_000 } },
    });

    // UNION maxAge with __typename selected (concrete member has no @cacheControl)
    await expect(
      exec('{ search { __typename ... on PlainBook { id title } } }'),
    ).resolves.toMatchObject({
      data: { search: { __typename: 'PlainBook', id: 'b1', title: 'Plain' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 25_000 } },
    });

    // UNION maxAge when returning null (must still cap at union's 25s, not member Author's 40s)
    await expect(
      exec('{ nullSearch { __typename ... on Author { id name } } }'),
    ).resolves.toMatchObject({
      data: { nullSearch: null },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 25_000 } },
    });

    // UNION scope: PRIVATE with __typename selected
    await expect(
      exec('{ privateSearch { __typename ... on PlainBook { id title } } }'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(
      exec('{ privateSearch { __typename ... on PlainBook { id title } } }', 'user-1'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: true, ttl: 120_000 } },
    });

    // INTERFACE and UNION maxAge: 0 disables caching
    const liveMediaRes = await exec('{ liveMedia { __typename id title } }');
    expect(liveMediaRes.errors).toBeUndefined();
    expect(liveMediaRes.data).toEqual({
      liveMedia: { __typename: 'PlainBook', id: 'b1', title: 'Live' },
    });
    expect(liveMediaRes.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });

    const liveSearchRes = await exec('{ liveSearch { __typename ... on PlainBook { id title } } }');
    expect(liveSearchRes.errors).toBeUndefined();
    expect(liveSearchRes.data).toEqual({
      liveSearch: { __typename: 'PlainBook', id: 'b1', title: 'Live' },
    });
    expect(liveSearchRes.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
  });

  it('protects aliased PRIVATE fields through Hive Gateway responseCaching config', async () => {
    const upstreamSchema = createCacheControlSubgraph();
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph,
      cache,
      responseCaching: {
        ttl: 120_000,
        includeExtensionMetadata: true,
        session: () => null,
      },
      plugins: () => [
        useCustomFetch(function (url, options) {
          if (String(url) === 'http://localhost:4001/graphql') {
            return upstreamServer.fetch(url, options);
          }
          return Response.error();
        }),
      ],
    });

    const query = '{ product { id secret: costPrice } }';
    const res1 = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(res1.status).toBe(200);
    expect(await res1.json()).toMatchObject({
      data: { product: { id: 'p1', secret: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    const res2 = await gw.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
  });

  it('ignores NaN in configured abstract-type TTLs while keeping 0 as an explicit TTL', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        interface Media {
          id: ID!
          title: String!
        }
        type Book implements Media {
          id: ID!
          title: String!
        }
        type Query {
          media: Media
        }
      `,
      resolvers: {
        Query: {
          media: () => ({ __typename: 'Book', id: 'b1', title: 'Dune' }),
        },
        Media: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);

    const nanCache = createMemoryCache();
    await using gwNan = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache: nanCache,
          ttl: 0,
          includeExtensionMetadata: true,
          ttlPerCoordinate: [{ coordinate: 'Media', ttl: Number.NaN }],
        }),
      ],
    });
    const nanRes = await gwNan.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ media { __typename id title } }' }),
    });
    expect(nanRes.status).toBe(200);
    expect(await nanRes.json()).toMatchObject({
      data: { media: { __typename: 'Book', id: 'b1', title: 'Dune' } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    const zeroCache = createMemoryCache();
    await using gwZero = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache: zeroCache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          ttlPerCoordinate: [{ coordinate: 'Media', ttl: 0 }],
        }),
      ],
    });
    const zeroRes = await gwZero.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ media { __typename id title } }' }),
    });
    expect(zeroRes.status).toBe(200);
    expect(await zeroRes.json()).toMatchObject({
      data: { media: { __typename: 'Book', id: 'b1', title: 'Dune' } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
  });

  it('enforces PRIVATE scope when a concrete implementer marks a field selected through an interface', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Item {
          id: ID!
          price: Int!
          label: String!
        }

        type PricedProduct implements Item {
          id: ID!
          price: Int! @cacheControl(scope: PRIVATE)
          label: String!
        }

        type FreeItem implements Item {
          id: ID!
          price: Int!
          label: String!
        }

        type Query {
          item: Item
        }
      `,
      resolvers: {
        Query: {
          item: () => ({ __typename: 'PricedProduct', id: 'p1', price: 99, label: 'Widget' }),
        },
        Item: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });

    async function exec(query: string, sessionHeader?: string) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    // Aliased concrete PRIVATE field selected on interface: must NOT cache anonymously
    await expect(exec('{ item { __typename id amount: price } }')).resolves.toMatchObject({
      data: { item: { __typename: 'PricedProduct', id: 'p1', amount: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(exec('{ item { __typename id amount: price } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // With a session, caches per session
    await expect(exec('{ item { __typename id amount: price } }', 'user-1')).resolves.toMatchObject(
      {
        extensions: { responseCache: { hit: false, didCache: true, ttl: 60_000 } },
      },
    );
    await expect(exec('{ item { __typename id amount: price } }', 'user-1')).resolves.toMatchObject(
      {
        extensions: { responseCache: { hit: true } },
      },
    );

    // Non-private interface field stays cacheable anonymously
    await expect(exec('{ item { __typename id label } }')).resolves.toMatchObject({
      data: { item: { __typename: 'PricedProduct', id: 'p1', label: 'Widget' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 60_000 } },
    });
    await expect(exec('{ item { __typename id label } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: true } },
    });
  });

  it('memoizes visited fragments on diamond fragment DAGs and respects skipped spreads', async () => {
    const upstreamSchema = createCacheControlSubgraph();
    await using yoga = createYoga({
      schema: upstreamSchema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });

    // 28-level binary diamond DAG: 2^28 paths without memoization, 29 nodes with memoization
    const depth = 28;
    const fragments: string[] = [];
    for (let i = 0; i < depth; i++) {
      fragments.push(`fragment F${i} on Product { ...F${i + 1} ...F${i + 1} }`);
    }
    fragments.push(`fragment F${depth} on Product { secret: costPrice }`);
    const diamondQuery = `query { product { id ...F0 } }\n${fragments.join('\n')}`;

    const diamondRes = await yoga.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: diamondQuery }),
    });
    expect(diamondRes.status).toBe(200);
    expect(await diamondRes.json()).toMatchObject({
      data: { product: { id: 'p1', secret: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // A skipped spread must not prevent a later included spread of the same fragment from running
    const skippedThenIncluded = /* GraphQL */ `
      query {
        product {
          id
          ...SecretLeaf @skip(if: true)
          ...SecretLeaf
        }
      }
      fragment SecretLeaf on Product {
        secret: costPrice
      }
    `;
    const skipRes = await yoga.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: skippedThenIncluded }),
    });
    expect(skipRes.status).toBe(200);
    expect(await skipRes.json()).toMatchObject({
      data: { product: { id: 'p1', secret: 99 } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
  });

  it('resets per-context directive TTL and private state across SCHEMA_RELOAD retries', async () => {
    function buildMediaSchema(directiveArgs: string) {
      return createSchema({
        typeDefs: /* GraphQL */ `
          enum CacheControlScope {
            PUBLIC
            PRIVATE
          }
          directive @cacheControl(
            maxAge: Int
            scope: CacheControlScope
            inheritMaxAge: Boolean
          ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

          interface Media @cacheControl(${directiveArgs}) {
            id: ID!
            title: String!
          }
          type Book implements Media {
            id: ID!
            title: String!
          }
          type Query {
            media: Media
          }
        `,
        resolvers: {
          Query: {
            media: () => ({ __typename: 'Book', id: 'b1', title: 'Dune' }),
          },
          Media: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        },
      });
    }

    const schemaV1 = buildMediaSchema('maxAge: 0, scope: PRIVATE');
    const schemaV2 = buildMediaSchema('maxAge: 30');
    let currentSchema = schemaV1;
    let attempt = 0;

    // Mimics Hive Gateway useRetryOnSchemaReload: retries paramsHandler with the same context
    const execHandlerByContext = new WeakMap<object, () => unknown>();
    await using yoga = createYoga({
      schema: () => currentSchema,
      plugins: [
        {
          onParams({ request, params, context, paramsHandler }) {
            execHandlerByContext.set(context as object, () =>
              paramsHandler({ request, params, context: context as any }),
            );
          },
          onExecute({ args, setExecuteFn }) {
            attempt += 1;
            if (attempt === 1) {
              setExecuteFn(() => ({
                errors: [
                  new GraphQLError('Schema reloaded', {
                    extensions: { code: 'SCHEMA_RELOAD' },
                  }),
                ],
              }));
            } else {
              args.schema = currentSchema;
            }
          },
          onExecutionResult({ context, result, setResult }) {
            const execHandler = execHandlerByContext.get(context as object);
            if (
              execHandler &&
              !Array.isArray(result) &&
              'errors' in result &&
              result.errors?.some(e => e.extensions?.code === 'SCHEMA_RELOAD')
            ) {
              currentSchema = schemaV2;
              execHandlerByContext.delete(context as object);
              return Promise.resolve(execHandler()).then(retryResult => {
                setResult(retryResult as ExecutionResult);
              });
            }
          },
        },
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 120_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });

    const query = '{ media { __typename id title } }';
    const res1 = await yoga.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(res1.status).toBe(200);
    expect(attempt).toBe(2);
    expect(await res1.json()).toMatchObject({
      data: { media: { __typename: 'Book', id: 'b1', title: 'Dune' } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 30_000 } },
    });

    const res2 = await yoga.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toMatchObject({
      extensions: { responseCache: { hit: true } },
    });
  });

  it('enforces PRIVATE scope on covariant concrete field return types selected through an interface', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Node {
          id: ID!
          value: String!
        }

        interface PrivateSubNode implements Node @cacheControl(scope: PRIVATE) {
          id: ID!
          value: String!
        }

        type PrivateNode implements Node @cacheControl(scope: PRIVATE) {
          id: ID!
          value: String!
        }

        type PublicNode implements Node {
          id: ID!
          value: String!
        }

        type PlainSubNode implements Node & PrivateSubNode {
          id: ID!
          value: String!
        }

        interface PrivateObjContainer {
          child: Node
        }

        type PrivateObjImpl implements PrivateObjContainer {
          child: PrivateNode
        }

        interface PrivateSubIfaceContainer {
          child: Node
        }

        type PrivateSubIfaceImpl implements PrivateSubIfaceContainer {
          child: PrivateSubNode
        }

        interface PublicContainer {
          child: Node
        }

        type PublicImpl implements PublicContainer {
          child: PublicNode
        }

        type Query {
          privateObjContainer: PrivateObjContainer
          privateObjContainerNull: PrivateObjContainer
          privateSubIfaceContainer: PrivateSubIfaceContainer
          publicContainer: PublicContainer
        }
      `,
      resolvers: {
        Query: {
          privateObjContainer: () => ({
            __typename: 'PrivateObjImpl',
            child: { __typename: 'PrivateNode', id: 'n1', value: 'secret-obj' },
          }),
          privateObjContainerNull: () => ({
            __typename: 'PrivateObjImpl',
            child: null,
          }),
          privateSubIfaceContainer: () => ({
            __typename: 'PrivateSubIfaceImpl',
            child: { __typename: 'PlainSubNode', id: 'n2', value: 'secret-sub-iface' },
          }),
          publicContainer: () => ({
            __typename: 'PublicImpl',
            child: { __typename: 'PublicNode', id: 'n3', value: 'public-val' },
          }),
        },
        PrivateObjContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        PrivateSubIfaceContainer: {
          __resolveType: (obj: { __typename: string }) => obj.__typename,
        },
        PublicContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        Node: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        PrivateSubNode: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    const cache = createMemoryCache();
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });

    async function exec(query: string, sessionHeader?: string) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    }

    // Covariant OBJECT return type (PrivateNode): non-null without __typename and null
    await expect(exec('{ privateObjContainer { child { value } } }')).resolves.toMatchObject({
      data: { privateObjContainer: { child: { value: 'secret-obj' } } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(exec('{ privateObjContainer { child { value } } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(exec('{ privateObjContainerNull { child { value } } }')).resolves.toMatchObject({
      data: { privateObjContainerNull: { child: null } },
      extensions: { responseCache: { hit: false, didCache: false } },
    });

    // Covariant sub-INTERFACE return type (PrivateSubNode -> PlainSubNode) with __typename
    await expect(
      exec('{ privateSubIfaceContainer { __typename child { __typename value } } }'),
    ).resolves.toMatchObject({
      data: {
        privateSubIfaceContainer: {
          __typename: 'PrivateSubIfaceImpl',
          child: { __typename: 'PlainSubNode', value: 'secret-sub-iface' },
        },
      },
      extensions: { responseCache: { hit: false, didCache: false } },
    });
    await expect(
      exec('{ privateSubIfaceContainer { __typename child { __typename value } } }', 'user-1'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: false, didCache: true, ttl: 60_000 } },
    });
    await expect(
      exec('{ privateSubIfaceContainer { __typename child { __typename value } } }', 'user-1'),
    ).resolves.toMatchObject({
      extensions: { responseCache: { hit: true } },
    });

    // Public covariant return type stays cacheable anonymously
    await expect(exec('{ publicContainer { child { value } } }')).resolves.toMatchObject({
      data: { publicContainer: { child: { value: 'public-val' } } },
      extensions: { responseCache: { hit: false, didCache: true, ttl: 60_000 } },
    });
    await expect(exec('{ publicContainer { child { value } } }')).resolves.toMatchObject({
      extensions: { responseCache: { hit: true } },
    });
  });

  it('applies maxAge of covariant concrete field return types selected through an interface', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Node {
          id: ID!
          value: String!
        }

        interface ShortIface implements Node @cacheControl(maxAge: 0) {
          id: ID!
          value: String!
        }

        type ShortLivedNode implements Node @cacheControl(maxAge: 0) {
          id: ID!
          value: String!
        }

        type TenSecondNode implements Node @cacheControl(maxAge: 10) {
          id: ID!
          value: String!
        }

        type PlainShortImpl implements Node & ShortIface {
          id: ID!
          value: String!
        }

        type PlainNode implements Node {
          id: ID!
          value: String!
        }

        interface ObjContainer {
          child: Node
        }

        type ObjImpl implements ObjContainer {
          child: ShortLivedNode
        }

        interface IfaceContainer {
          child: Node
        }

        type IfaceImpl implements IfaceContainer {
          child: ShortIface
        }

        interface TenContainer {
          child: Node
        }

        type TenImpl implements TenContainer {
          child: TenSecondNode
        }

        interface PlainContainer {
          child: Node
        }

        type PlainImpl implements PlainContainer {
          child: PlainNode
        }

        type Query {
          objContainer: ObjContainer
          objContainerNull: ObjContainer
          ifaceContainer: IfaceContainer
          ifaceContainerNull: IfaceContainer
          tenContainer: TenContainer
          plainContainer: PlainContainer
        }
      `,
      resolvers: {
        Query: {
          objContainer: () => ({
            __typename: 'ObjImpl',
            child: { __typename: 'ShortLivedNode', id: 'n1', value: 'v1' },
          }),
          objContainerNull: () => ({ __typename: 'ObjImpl', child: null }),
          ifaceContainer: () => ({
            __typename: 'IfaceImpl',
            child: { __typename: 'PlainShortImpl', id: 'n2', value: 'v2' },
          }),
          ifaceContainerNull: () => ({ __typename: 'IfaceImpl', child: null }),
          tenContainer: () => ({
            __typename: 'TenImpl',
            child: { __typename: 'TenSecondNode', id: 'n3', value: 'v3' },
          }),
          plainContainer: () => ({
            __typename: 'PlainImpl',
            child: { __typename: 'PlainNode', id: 'n4', value: 'v4' },
          }),
        },
        ObjContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        IfaceContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        TenContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        PlainContainer: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        Node: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        ShortIface: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });
    await using directYoga = createYoga({
      schema: upstreamSchema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });

    for (const server of [gw, directYoga]) {
      const exec = async (query: string) => {
        const res = await server.fetch('http://localhost:4000/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as ExecutionResult;
      };
      const expectNotCached = async (query: string, expectedData: Record<string, unknown>) => {
        const result = await exec(query);
        expect(result.errors).toBeUndefined();
        expect(result.data).toEqual(expectedData);
        expect(result.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
      };

      // Covariant OBJECT return type with maxAge 0, without __typename and null
      await expectNotCached('{ objContainer { child { value } } }', {
        objContainer: { child: { value: 'v1' } },
      });
      await expectNotCached('{ objContainer { child { value } } }', {
        objContainer: { child: { value: 'v1' } },
      });
      await expectNotCached('{ objContainerNull { child { value } } }', {
        objContainerNull: { child: null },
      });

      // Covariant sub-INTERFACE return type with maxAge 0, with and without __typename, and null
      await expectNotCached('{ ifaceContainer { child { value } } }', {
        ifaceContainer: { child: { value: 'v2' } },
      });
      await expectNotCached('{ ifaceContainer { __typename child { __typename value } } }', {
        ifaceContainer: {
          __typename: 'IfaceImpl',
          child: { __typename: 'PlainShortImpl', value: 'v2' },
        },
      });
      await expectNotCached('{ ifaceContainerNull { child { value } } }', {
        ifaceContainerNull: { child: null },
      });

      // Positive covariant maxAge caps the global TTL (minimum), and a public return type keeps it
      await expect(
        exec('{ tenContainer { __typename child { __typename value } } }'),
      ).resolves.toMatchObject({
        data: {
          tenContainer: {
            __typename: 'TenImpl',
            child: { __typename: 'TenSecondNode', value: 'v3' },
          },
        },
        extensions: { responseCache: { hit: false, didCache: true, ttl: 10_000 } },
      });
      await expect(exec('{ plainContainer { child { value } } }')).resolves.toMatchObject({
        data: { plainContainer: { child: { value: 'v4' } } },
        extensions: { responseCache: { hit: false, didCache: true, ttl: 60_000 } },
      });
      await expect(exec('{ plainContainer { child { value } } }')).resolves.toMatchObject({
        extensions: { responseCache: { hit: true } },
      });
    }
  });

  it('ignores unreachable interface implementations when intersecting fragment type conditions', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Node {
          id: ID!
          value: String!
        }

        type PublicNode implements Node {
          id: ID!
          value: String!
        }

        type ShortNode implements Node @cacheControl(maxAge: 0) {
          id: ID!
          value: String!
        }

        type PrivateNode implements Node @cacheControl(scope: PRIVATE) {
          id: ID!
          value: String!
        }

        interface Container {
          child: Node
        }

        type PublicContainer implements Container {
          child: PublicNode
        }

        type ShortContainer implements Container {
          child: ShortNode
        }

        type PrivateContainer implements Container {
          child: PrivateNode
        }

        type Query {
          publicContainer: PublicContainer
          shortContainer: ShortContainer
          privateContainer: PrivateContainer
          anyContainer: Container
        }
      `,
      resolvers: {
        Query: {
          publicContainer: () => ({
            __typename: 'PublicContainer',
            child: { __typename: 'PublicNode', id: 'n1', value: 'pub' },
          }),
          shortContainer: () => ({
            __typename: 'ShortContainer',
            child: { __typename: 'ShortNode', id: 'n2', value: 'short' },
          }),
          privateContainer: () => ({
            __typename: 'PrivateContainer',
            child: { __typename: 'PrivateNode', id: 'n3', value: 'priv' },
          }),
          anyContainer: () => ({
            __typename: 'ShortContainer',
            child: { __typename: 'ShortNode', id: 'n2', value: 'short' },
          }),
        },
        Container: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        Node: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });

    const exec = async (query: string, sessionHeader?: string) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await gw.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // PublicContainer selecting via ... on Container must NOT inherit unreachable ShortContainer/PrivateContainer
    const pubInline1 = await exec('{ publicContainer { ... on Container { child { value } } } }');
    expect(pubInline1.errors).toBeUndefined();
    expect(pubInline1.data).toEqual({ publicContainer: { child: { value: 'pub' } } });
    expect(pubInline1.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 60_000,
    });
    const pubInline2 = await exec('{ publicContainer { ... on Container { child { value } } } }');
    expect(pubInline2.extensions?.responseCache).toMatchObject({ hit: true });

    // Same named fragment spread under both PublicContainer and ShortContainer must check both type sets
    const sharedFragQuery = /* GraphQL */ `
      query {
        publicContainer {
          ...ContainerChild
        }
        shortContainer {
          ...ContainerChild
        }
      }
      fragment ContainerChild on Container {
        child {
          value
        }
      }
    `;
    const sharedFragRes = await exec(sharedFragQuery);
    expect(sharedFragRes.errors).toBeUndefined();
    expect(sharedFragRes.data).toEqual({
      publicContainer: { child: { value: 'pub' } },
      shortContainer: { child: { value: 'short' } },
    });
    expect(sharedFragRes.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: false,
    });

    // PrivateContainer isolated from ShortNode: blocked anonymously, cached with session
    const privAnon = await exec('{ privateContainer { ... on Container { child { value } } } }');
    expect(privAnon.errors).toBeUndefined();
    expect(privAnon.data).toEqual({ privateContainer: { child: { value: 'priv' } } });
    expect(privAnon.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    const privSess = await exec(
      '{ privateContainer { ... on Container { child { value } } } }',
      'user-1',
    );
    expect(privSess.errors).toBeUndefined();
    expect(privSess.data).toEqual({ privateContainer: { child: { value: 'priv' } } });
    expect(privSess.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 60_000,
    });

    // Abstract Container field still honors reachable ShortContainer/PrivateContainer
    const abstractRes = await exec('{ anyContainer { child { value } } }');
    expect(abstractRes.errors).toBeUndefined();
    expect(abstractRes.data).toEqual({ anyContainer: { child: { value: 'short' } } });
    expect(abstractRes.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: false,
    });
  });

  it('applies abstract fragment maxAge, inherited interface field TTLs, and per-type fragment memoization', async () => {
    const upstreamSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.1", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }

        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Item {
          id: ID!
          value: String!
        }

        interface ShortItem implements Item @cacheControl(maxAge: 0) {
          id: ID!
          value: String!
        }

        interface LimitedItem {
          value: String! @cacheControl(maxAge: 0)
        }

        interface MidA implements Item {
          id: ID!
          value: String!
        }

        interface MidB implements Item {
          id: ID!
          value: String!
        }

        type Product implements Item & ShortItem & LimitedItem & MidA {
          id: ID!
          value: String!
        }

        type OverrideProduct implements Item & LimitedItem & MidB {
          id: ID!
          value: String! @cacheControl(maxAge: 20)
        }

        type PlainProduct implements Item & MidA & MidB {
          id: ID!
          value: String!
        }

        type Query {
          item: Item
          plainItem: PlainProduct
          overrideItem: OverrideProduct
        }
      `,
      resolvers: {
        Query: {
          item: () => ({ __typename: 'Product', id: 'p1', value: 'v1' }),
          plainItem: () => ({ __typename: 'PlainProduct', id: 'p2', value: 'v2' }),
          overrideItem: () => ({ __typename: 'OverrideProduct', id: 'p3', value: 'v3' }),
        },
        Item: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        ShortItem: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        LimitedItem: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        MidA: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        MidB: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });
    const supergraph = getUnifiedGraphGracefully([
      {
        name: 'upstream',
        schema: upstreamSchema,
        url: 'http://localhost:4001/graphql',
      },
    ]);
    await using upstreamServer = createYoga({ schema: upstreamSchema });
    await using gw = createGatewayRuntime({
      supergraph,
      plugins: ctx => [
        useCustomFetch((url, options) => upstreamServer.fetch(url, options)),
        useMeshResponseCache({
          ...ctx,
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });
    await using directYoga = createYoga({
      schema: upstreamSchema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
        }),
      ],
    });

    for (const server of [gw, directYoga]) {
      const exec = async (query: string) => {
        const res = await server.fetch('http://localhost:4000/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as ExecutionResult;
      };

      // Matching abstract fragment condition applies ShortItem maxAge: 0
      const matchingFrag = await exec('{ item { __typename ... on ShortItem { id } } }');
      expect(matchingFrag.errors).toBeUndefined();
      expect(matchingFrag.data).toEqual({ item: { __typename: 'Product', id: 'p1' } });
      expect(matchingFrag.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });

      // Skipped abstract fragment must NOT cap TTL
      const skippedFrag = await exec(
        '{ item { __typename id ... on ShortItem @skip(if: true) { id } } }',
      );
      expect(skippedFrag.errors).toBeUndefined();
      expect(skippedFrag.data).toEqual({ item: { __typename: 'Product', id: 'p1' } });
      expect(skippedFrag.extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: true,
        ttl: 60_000,
      });

      // Nonmatching abstract fragment on PlainProduct (does not implement ShortItem) must NOT cap TTL
      const nonMatchingFrag = await exec(
        '{ plainItem { ... on Item { id ... on ShortItem { id } } } }',
      );
      expect(nonMatchingFrag.errors).toBeUndefined();
      expect(nonMatchingFrag.data).toEqual({ plainItem: { id: 'p2' } });
      expect(nonMatchingFrag.extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: true,
        ttl: 60_000,
      });

      // Inherited field TTL from LimitedItem.value (maxAge: 0) applies through Item
      const inheritedZero = await exec('{ item { __typename value } }');
      expect(inheritedZero.errors).toBeUndefined();
      expect(inheritedZero.data).toEqual({ item: { __typename: 'Product', value: 'v1' } });
      expect(inheritedZero.extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: false,
      });

      // Direct field override on OverrideProduct.value (maxAge: 20) overrides LimitedItem.value (0)
      const directOverride = await exec('{ overrideItem { ... on Item { value } } }');
      expect(directOverride.errors).toBeUndefined();
      expect(directOverride.data).toEqual({ overrideItem: { value: 'v3' } });
      expect(directOverride.extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: true,
        ttl: 20_000,
      });

      // PlainProduct (does not implement LimitedItem) stays cached at global TTL
      const plainThroughIface = await exec('{ plainItem { ... on Item { value } } }');
      expect(plainThroughIface.errors).toBeUndefined();
      expect(plainThroughIface.data).toEqual({ plainItem: { value: 'v2' } });
      expect(plainThroughIface.extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: true,
        ttl: 60_000,
      });

      // Overlapping narrowing DAG across multiple concrete types memoizes per (fragment, type)
      const depth = 5;
      const dagFrags: string[] = [];
      for (let i = 0; i < depth; i++) {
        dagFrags.push(
          `fragment D${i} on Item { ... on MidA { ...D${i + 1} } ... on MidB { ...D${i + 1} } ...D${i + 1} }`,
        );
      }
      dagFrags.push(`fragment D${depth} on Item { ... on ShortItem { id } }`);
      const dagQuery = `query { item { __typename ...D0 } }\n${dagFrags.join('\n')}`;
      const dagRes = await exec(dagQuery);
      expect(dagRes.errors).toBeUndefined();
      expect(dagRes.data).toEqual({ item: { __typename: 'Product', id: 'p1' } });
      expect(dagRes.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    }
  });

  it('uses Envelop type TTL precedence consistently across direct and interface paths', async () => {
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type Product implements Node {
          id: ID!
        }
        interface Container {
          child: Node
        }
        type Impl implements Container {
          child: Product
        }
        type Query {
          directProduct: Product
          container: Container
        }
      `,
      resolvers: {
        Query: {
          directProduct: () => ({ id: 'p1' }),
          container: () => ({ __typename: 'Impl', child: { __typename: 'Product', id: 'p1' } }),
        },
        Container: { __resolveType: (obj: { __typename: string }) => obj.__typename },
        Node: { __resolveType: (obj: { __typename: string }) => obj.__typename },
      },
    });

    // ttlPerType (30s) overrides ttlPerSchemaCoordinate (0) on both direct and interface paths
    await using yogaTypeWins = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          includeExtensionMetadata: true,
          session: () => null,
          ttlPerType: { Product: 30_000 },
          ttlPerSchemaCoordinate: { Product: 0 },
        }),
      ],
    });
    const postTypeWins = async (query: string) => {
      const res = await yogaTypeWins.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };
    const directTypeWins = await postTypeWins('{ directProduct { id } }');
    expect(directTypeWins.errors).toBeUndefined();
    expect(directTypeWins.data).toEqual({ directProduct: { id: 'p1' } });
    expect(directTypeWins.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 30_000,
    });
    const ifaceTypeWins = await postTypeWins('{ container { child { id } } }');
    expect(ifaceTypeWins.errors).toBeUndefined();
    expect(ifaceTypeWins.data).toEqual({ container: { child: { id: 'p1' } } });
    expect(ifaceTypeWins.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 30_000,
    });

    // Effective zero from ttlPerType disables caching on both direct and interface paths
    await using yogaZeroWins = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          includeExtensionMetadata: true,
          session: () => null,
          ttlPerType: { Product: 0 },
          ttlPerSchemaCoordinate: { Product: 30_000 },
        }),
      ],
    });
    const postZeroWins = async (query: string) => {
      const res = await yogaZeroWins.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };
    const directZeroWins = await postZeroWins('{ directProduct { id } }');
    expect(directZeroWins.errors).toBeUndefined();
    expect(directZeroWins.data).toEqual({ directProduct: { id: 'p1' } });
    expect(directZeroWins.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    const ifaceZeroWins = await postZeroWins('{ container { child { id } } }');
    expect(ifaceZeroWins.errors).toBeUndefined();
    expect(ifaceZeroWins.data).toEqual({ container: { child: { id: 'p1' } } });
    expect(ifaceZeroWins.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });

    // NaN in ttlPerType must not overwrite a valid ttlPerSchemaCoordinate 0
    await using yogaNanType = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: () => null,
          ttlPerType: { Product: Number.NaN },
          ttlPerSchemaCoordinate: { Product: 0 },
        }),
      ],
    });
    const postNanType = async (query: string) => {
      const res = await yogaNanType.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };
    const directNanType = await postNanType('{ directProduct { id } }');
    expect(directNanType.errors).toBeUndefined();
    expect(directNanType.data).toEqual({ directProduct: { id: 'p1' } });
    expect(directNanType.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    const ifaceNanType = await postNanType('{ container { child { id } } }');
    expect(ifaceNanType.errors).toBeUndefined();
    expect(ifaceNanType.data).toEqual({ container: { child: { id: 'p1' } } });
    expect(ifaceNanType.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });

    // Infinity TTL is treated as no constraint on both direct and covariant paths (falls back to global 0)
    await using yogaInfCoord = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 0,
          includeExtensionMetadata: true,
          session: () => null,
          ttlPerSchemaCoordinate: { Product: Number.POSITIVE_INFINITY },
        }),
      ],
    });
    const postInfCoord = async (query: string) => {
      const res = await yogaInfCoord.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };
    const directInf = await postInfCoord('{ directProduct { id } }');
    expect(directInf.errors).toBeUndefined();
    expect(directInf.data).toEqual({ directProduct: { id: 'p1' } });
    expect(directInf.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    const ifaceInf = await postInfCoord('{ container { child { id } } }');
    expect(ifaceInf.errors).toBeUndefined();
    expect(ifaceInf.data).toEqual({ container: { child: { id: 'p1' } } });
    expect(ifaceInf.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
  });

  it('honors concrete PUBLIC and TTL overrides when selecting through a sub-interface', async () => {
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }
        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        interface Base {
          privVal: String! @cacheControl(scope: PRIVATE)
          ttlVal: String! @cacheControl(maxAge: 0)
        }

        interface Mid implements Base {
          privVal: String!
          ttlVal: String!
          midPriv: String! @cacheControl(scope: PRIVATE)
        }

        type Product implements Base & Mid {
          privVal: String! @cacheControl(scope: PUBLIC)
          ttlVal: String! @cacheControl(maxAge: 20)
          midPriv: String! @cacheControl(scope: PUBLIC)
        }

        type InheritingProduct implements Base & Mid {
          privVal: String!
          ttlVal: String!
          midPriv: String!
        }

        type Query {
          product: Product
          inheriting: InheritingProduct
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ privVal: 'pub', ttlVal: '20s', midPriv: 'mp' }),
          inheriting: () => ({ privVal: 'priv', ttlVal: '0s', midPriv: 'mp2' }),
        },
        Base: { __resolveType: () => 'Product' },
        Mid: { __resolveType: () => 'Product' },
      },
    });
    await using yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: createMemoryCache(),
          ttl: 60_000,
          includeExtensionMetadata: true,
          session: req => req.headers.get('x-session'),
        }),
      ],
    });
    const exec = async (query: string, sessionHeader?: string) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionHeader != null) {
        headers['x-session'] = sessionHeader;
      }
      const res = await yoga.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // Concrete PUBLIC override honored both directly and through ... on Mid
    const directPub = await exec('{ product { privVal } }');
    expect(directPub.errors).toBeUndefined();
    expect(directPub.data).toEqual({ product: { privVal: 'pub' } });
    expect(directPub.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 60_000,
    });
    const midPub = await exec('{ product { ... on Mid { privVal } } }');
    expect(midPub.errors).toBeUndefined();
    expect(midPub.data).toEqual({ product: { privVal: 'pub' } });
    expect(midPub.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 60_000,
    });

    // Concrete type without override still inherits Base.privVal PRIVATE through ... on Mid
    const midInheritPrivAnon = await exec('{ inheriting { ... on Mid { privVal } } }');
    expect(midInheritPrivAnon.errors).toBeUndefined();
    expect(midInheritPrivAnon.data).toEqual({ inheriting: { privVal: 'priv' } });
    expect(midInheritPrivAnon.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: false,
    });
    const midInheritPrivSess = await exec('{ inheriting { ... on Mid { privVal } } }', 'user-1');
    expect(midInheritPrivSess.errors).toBeUndefined();
    expect(midInheritPrivSess.data).toEqual({ inheriting: { privVal: 'priv' } });
    expect(midInheritPrivSess.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 60_000,
    });

    // Selected coordinate Mid.midPriv itself is PRIVATE, so it stays blocked anonymously
    const directMidPriv = await exec('{ product { ... on Mid { midPriv } } }');
    expect(directMidPriv.errors).toBeUndefined();
    expect(directMidPriv.data).toEqual({ product: { midPriv: 'mp' } });
    expect(directMidPriv.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: false,
    });

    // Concrete TTL override (20s) honored both directly and through ... on Mid
    const directTtl = await exec('{ product { ttlVal } }');
    expect(directTtl.errors).toBeUndefined();
    expect(directTtl.data).toEqual({ product: { ttlVal: '20s' } });
    expect(directTtl.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 20_000,
    });
    const midTtl = await exec('{ product { ... on Mid { ttlVal } } }');
    expect(midTtl.errors).toBeUndefined();
    expect(midTtl.data).toEqual({ product: { ttlVal: '20s' } });
    expect(midTtl.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
      ttl: 20_000,
    });

    // Concrete type without TTL override still inherits Base.ttlVal maxAge: 0 through ... on Mid
    const midInheritZero = await exec('{ inheriting { ... on Mid { ttlVal } } }');
    expect(midInheritZero.errors).toBeUndefined();
    expect(midInheritZero.data).toEqual({ inheriting: { ttlVal: '0s' } });
    expect(midInheritZero.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: false,
    });
  });
});

describe('Federation @cacheTag indexing and invalidation', () => {
  it('indexes static, $args, and $key tags (including unselected nested keys and abstract types) and invalidates by tag', async () => {
    let listCalls = 0;
    let productCalls = 0;
    let searchCalls = 0;
    let emptyCalls = 0;
    const productsData: Record<
      string,
      { sku: string; org: { id: string; title: string }; name: string; nickname: string | null }
    > = {
      SKU1: { sku: 'SKU1', org: { id: 'org1', title: 'Acme' }, name: 'Widget', nickname: null },
      SKU2: { sku: 'SKU2', org: { id: 'org2', title: 'Beta' }, name: 'Gadget', nickname: 'Gad' },
    };

    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        input ProductFilter {
          category: String!
        }

        type Org {
          id: ID!
          title: String!
        }

        interface Node {
          name: String!
        }

        type Product implements Node
          @cacheTag(format: "product")
          @cacheTag(format: "product:{$key.org.id}:{$key.sku}")
          @cacheTag(format: "nick-{$key.sku}-{$key.nickname}") {
          sku: String!
          org: Org!
          name: String!
          nickname: String
        }

        type Query {
          products: [Product!]! @cacheTag(format: "products-list")
          emptyProducts: [Product!]!
          productBySku(sku: String!): Product @cacheTag(format: "arg-sku-{$args.sku}")
          byFilter(filter: ProductFilter!): [Product!]!
            @cacheTag(format: "cat-{$args.filter.category}")
          nodeBySku(sku: String!): Node
        }

        type Mutation {
          renameProduct(sku: String!, name: String!): Product
        }
      `,
      resolvers: {
        Node: {
          __resolveType: () => 'Product',
        },
        Query: {
          products: () => {
            listCalls++;
            return Object.values(productsData);
          },
          emptyProducts: () => {
            emptyCalls++;
            return [];
          },
          productBySku: (_: unknown, { sku }: { sku: string }) => {
            productCalls++;
            return productsData[sku] ?? null;
          },
          byFilter: (_: unknown, { filter }: { filter: { category: string } }) => {
            searchCalls++;
            return filter.category === 'tools' ? [productsData.SKU1] : [productsData.SKU2];
          },
          nodeBySku: (_: unknown, { sku }: { sku: string }) => productsData[sku] ?? null,
        },
        Mutation: {
          renameProduct: (_: unknown, { sku, name }: { sku: string; name: string }) => {
            const p = productsData[sku];
            if (p) {
              p.name = name;
            }
            return p ?? null;
          },
        },
      },
    });

    const cache = createMemoryCache();
    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
        }),
      ],
    });

    const exec = async (query: string, variables?: Record<string, unknown>) => {
      const res = await yoga.fetch('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // 1. Static tag on Query field + entity key injection (sku and org NOT selected by client)
    const p1 = await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU1' });
    expect(p1.errors).toBeUndefined();
    expect(p1.data).toEqual({ productBySku: { name: 'Widget' } });
    expect(p1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });

    const p2 = await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU2' });
    expect(p2.data).toEqual({ productBySku: { name: 'Gadget' } });
    expect(p2.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect(productCalls).toBe(2);

    // Both hit cache on repeat
    expect(
      (await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU1' }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: true });
    expect(
      (await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU2' }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: true });

    // Invalidate SKU1 via nested composite $key tag (with colons in tag) -> only SKU1 evicted
    await invalidateResponseCacheByTags(cache, ['product:org1:SKU1']);
    expect(
      (await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU1' }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });
    expect(
      (await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU2' }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: true });

    // Nullable key field interpolates null as empty string ("nick-SKU1-")
    await invalidateResponseCacheByTags(cache, ['nick-SKU1-']);
    expect(
      (await exec('query ($s: String!) { productBySku(sku: $s) { name } }', { s: 'SKU1' }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });

    // 2. Nested $args placeholder on Query field
    const filter1 = await exec(
      'query ($cat: String = "tools") { byFilter(filter: { category: $cat }) { name } }',
    );
    expect(filter1.data).toEqual({ byFilter: [{ name: 'Widget' }] });
    expect(filter1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect(
      (
        await exec(
          'query ($cat: String = "tools") { byFilter(filter: { category: $cat }) { name } }',
        )
      ).extensions?.responseCache,
    ).toMatchObject({ hit: true });
    await invalidateResponseCacheByTags(cache, ['cat-tools']);
    expect(
      (
        await exec(
          'query ($cat: String = "tools") { byFilter(filter: { category: $cat }) { name } }',
        )
      ).extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });
    expect(searchCalls).toBe(2);

    // 3. Static tag on Query field
    const list1 = await exec('{ products { name } }');
    expect(list1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect((await exec('{ products { name } }')).extensions?.responseCache).toMatchObject({
      hit: true,
    });
    await invalidateResponseCacheByTags(cache, ['products-list']);
    expect((await exec('{ products { name } }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(listCalls).toBe(2);

    // 4. Abstract INTERFACE selection without __typename still tags concrete Product and strips aliases
    const node1 = await exec('{ nodeBySku(sku: "SKU1") { name } }');
    expect(node1.data).toEqual({ nodeBySku: { name: 'Widget' } });
    expect(node1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect(
      (await exec('{ nodeBySku(sku: "SKU1") { name } }')).extensions?.responseCache,
    ).toMatchObject({ hit: true });
    await invalidateResponseCacheByTags(cache, ['product:org1:SKU1']);
    expect(
      (await exec('{ nodeBySku(sku: "SKU1") { name } }')).extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });

    // 5. Empty list infers static entity tag "product"
    const empty1 = await exec('{ emptyProducts { name } }');
    expect(empty1.data).toEqual({ emptyProducts: [] });
    expect(empty1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect((await exec('{ emptyProducts { name } }')).extensions?.responseCache).toMatchObject({
      hit: true,
    });
    expect(emptyCalls).toBe(1);

    // 6. Mutation returning Product (without selecting sku or org!) auto-invalidates entity tags
    const mut = await exec('mutation { renameProduct(sku: "SKU1", name: "Widget v2") { name } }');
    expect(mut.errors).toBeUndefined();
    expect(mut.data).toEqual({ renameProduct: { name: 'Widget v2' } });

    // Both SKU1 query and emptyProducts (tagged with static "product") are invalidated
    const afterMut = await exec('query ($s: String!) { productBySku(sku: $s) { name } }', {
      s: 'SKU1',
    });
    expect(afterMut.data).toEqual({ productBySku: { name: 'Widget v2' } });
    expect(afterMut.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    expect((await exec('{ emptyProducts { name } }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(emptyCalls).toBe(2);

    // Zero leftover tag index keys after invalidating all tags
    await invalidateResponseCacheByTags(cache, [
      'product',
      'products-list',
      'cat-tools',
      'arg-sku-SKU1',
      'arg-sku-SKU2',
    ]);
    expect(await cache.getKeysByPrefix('response-cache:')).toEqual([]);
  });

  it('respects invalidateViaMutation: false while still supporting manual invalidateResponseCacheByTags', async () => {
    let currentName = 'Initial';
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        type Product @cacheTag(format: "product-{$key.sku}") {
          sku: String!
          name: String!
        }

        type Query {
          product: Product!
        }

        type Mutation {
          rename(name: String!): Product!
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ sku: 'S1', name: currentName }),
        },
        Mutation: {
          rename: (_: unknown, { name }: { name: string }) => {
            currentName = name;
            return { sku: 'S1', name: currentName };
          },
        },
      },
    });

    const cache = createMemoryCache();
    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache,
          ttl: 60_000,
          invalidateViaMutation: false,
          includeExtensionMetadata: true,
        }),
      ],
    });

    const exec = async (query: string) => {
      const res = await yoga.fetch('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      return (await res.json()) as ExecutionResult;
    };

    expect((await exec('{ product { name } }')).data).toEqual({ product: { name: 'Initial' } });
    await exec('mutation { rename(name: "Updated") { name } }');
    // Still cached because invalidateViaMutation is false
    const stillCached = await exec('{ product { name } }');
    expect(stillCached.data).toEqual({ product: { name: 'Initial' } });
    expect(stillCached.extensions?.responseCache).toMatchObject({ hit: true });

    // Manual invalidation by tag clears it
    await invalidateResponseCacheByTags(cache, ['product-S1']);
    const refreshed = await exec('{ product { name } }');
    expect(refreshed.data).toEqual({ product: { name: 'Updated' } });
    expect(refreshed.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
  });

  it('propagates multi-subgraph Federation v2.12 @cacheTag through Mesh Compose and Hive Gateway responseCaching', async () => {
    let productVersion = 1;
    let reviewVersion = 1;

    const productsSubgraph = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }
        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.12"
            import: ["@key", "@composeDirective", "@cacheTag"]
          )
          @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
          @composeDirective(name: "@cacheControl")

        type Product
          @key(fields: "sku")
          @cacheControl(maxAge: 60)
          @cacheTag(format: "product-{$key.sku}")
          @cacheTag(format: "catalog") {
          sku: String!
          name: String!
        }

        type Query {
          product(sku: String!): Product @cacheTag(format: "query-product-{$args.sku}")
        }
      `,
      resolvers: {
        Query: {
          product: (_: unknown, { sku }: { sku: string }) => ({
            sku,
            name: `Widget-${sku}-v${productVersion}`,
          }),
        },
        Product: {
          __resolveReference: (ref: { sku: string }) => ({
            sku: ref.sku,
            name: `Widget-${ref.sku}-v${productVersion}`,
          }),
        },
      },
    });

    const reviewsSubgraph = createSchema({
      typeDefs: /* GraphQL */ `
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

        type Product
          @key(fields: "sku")
          @cacheTag(format: "product-{$key.sku}")
          @cacheTag(format: "reviews-{$key.sku}") {
          sku: String!
          reviews: [String!]!
        }

        type Query {
          _reviewsHealth: Boolean
        }
      `,
      resolvers: {
        Query: {
          _reviewsHealth: () => true,
        },
        Product: {
          __resolveReference: (ref: { sku: string }) => ({
            sku: ref.sku,
            reviews: [`Great-${ref.sku}-v${reviewVersion}`],
          }),
        },
      },
    });

    const reviewsExecutableSchema = createSchema({
      typeDefs: /* GraphQL */ `
        scalar _Any
        union _Entity = Product

        type Product {
          sku: String!
          reviews: [String!]!
        }

        type Query {
          _reviewsHealth: Boolean
          _entities(representations: [_Any!]!): [_Entity]!
        }
      `,
      resolvers: {
        _Entity: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename || 'Product',
        },
        Query: {
          _reviewsHealth: () => true,
          _entities: (
            _: unknown,
            { representations }: { representations: Array<{ __typename: string; sku: string }> },
          ) =>
            representations.map(rep => ({
              __typename: rep.__typename,
              sku: rep.sku,
              reviews: [`Great-${rep.sku}-v${reviewVersion}`],
            })),
        },
      },
    });

    const productsYoga = createYoga({ schema: productsSubgraph, graphqlEndpoint: '/products' });
    const reviewsYoga = createYoga({
      schema: reviewsExecutableSchema,
      graphqlEndpoint: '/reviews',
    });

    const supergraphSdl = getUnifiedGraphGracefully([
      { name: 'products', schema: productsSubgraph, url: 'http://products.local/products' },
      { name: 'reviews', schema: reviewsSubgraph, url: 'http://reviews.local/reviews' },
    ]);

    expect(supergraphSdl).toContain(
      '@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)',
    );
    expect(supergraphSdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS, REVIEWS\], name: "cacheTag", args: \{\s*format: "product-\{\$key\.sku\}"\s*\}\)/,
    );
    expect(supergraphSdl).toMatch(
      /@join__directive\(graphs: \[REVIEWS\], name: "cacheTag", args: \{\s*format: "reviews-\{\$key\.sku\}"\s*\}\)/,
    );

    const cache = createMemoryCache();
    await using gateway = createGatewayRuntime({
      supergraph: supergraphSdl,
      cache,
      responseCaching: {
        session: () => null,
        ttl: 120_000,
        includeExtensionMetadata: true,
      },
      plugins: () => [
        useCustomFetch(async (url, init) => {
          const urlStr = String(url);
          if (urlStr.startsWith('http://products.local/products')) {
            return productsYoga.fetch(urlStr, init);
          }
          return reviewsYoga.fetch(urlStr, init);
        }),
      ],
    });

    const exec = async (query: string) => {
      const res = await gateway.fetch('http://gateway/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // Query without selecting key field `sku`
    const r1 = await exec('{ product(sku: "ABC") { name reviews } }');
    expect(r1.errors).toBeUndefined();
    expect(r1.data).toEqual({
      product: { name: 'Widget-ABC-v1', reviews: ['Great-ABC-v1'] },
    });
    expect(r1.extensions?.responseCache).toMatchObject({ hit: false, didCache: true, ttl: 60_000 });

    const r2 = await exec('{ product(sku: "ABC") { name reviews } }');
    expect(r2.extensions?.responseCache).toMatchObject({ hit: true });

    // Invalidate using the tag declared ONLY in the reviews subgraph ("reviews-ABC")
    reviewVersion = 2;
    await invalidateResponseCacheByTags(cache, ['reviews-ABC']);
    const r3 = await exec('{ product(sku: "ABC") { name reviews } }');
    expect(r3.data).toEqual({
      product: { name: 'Widget-ABC-v1', reviews: ['Great-ABC-v2'] },
    });
    expect(r3.extensions?.responseCache).toMatchObject({ hit: false, didCache: true, ttl: 60_000 });

    // Invalidate using the Query field $args tag ("query-product-ABC")
    productVersion = 2;
    await invalidateResponseCacheByTags(cache, ['query-product-ABC']);
    const r4 = await exec('{ product(sku: "ABC") { name reviews } }');
    expect(r4.data).toEqual({
      product: { name: 'Widget-ABC-v2', reviews: ['Great-ABC-v2'] },
    });
    expect(r4.extensions?.responseCache).toMatchObject({ hit: false, didCache: true, ttl: 60_000 });
  });

  it('isolates union key aliases across conflicting field types, skips uncached PRIVATE/maxAge:0 entries, and invalidates across sessions on async KeyValueCache', async () => {
    const store = new Map<string, unknown>();
    const asyncCache: KeyValueCache = {
      async get(key) {
        return store.get(key) as any;
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        return store.delete(key);
      },
      async getKeysByPrefix(prefix) {
        return [...store.keys()].filter(key => key.startsWith(prefix));
      },
    };

    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        enum CacheControlScope {
          PUBLIC
          PRIVATE
        }
        directive @cacheControl(
          maxAge: Int
          scope: CacheControlScope
          inheritMaxAge: Boolean
        ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        type Book @cacheTag(format: "book-{$key.code}") {
          code: Int!
          title: String!
        }

        type Movie @cacheTag(format: "movie-{$key.code}") {
          code: String!
          title: String!
        }

        union SearchResult = Book | Movie

        type Query {
          search(kind: String!): SearchResult
          secretItem: String @cacheControl(scope: PRIVATE) @cacheTag(format: "secret")
          liveItem: String @cacheControl(maxAge: 0) @cacheTag(format: "live")
        }
      `,
      resolvers: {
        SearchResult: {
          __resolveType: (obj: { __typename: string }) => obj.__typename,
        },
        Query: {
          search: (_: unknown, { kind }: { kind: string }) =>
            kind === 'book'
              ? { __typename: 'Book', code: 42, title: 'Dune' }
              : { __typename: 'Movie', code: 'M-9', title: 'Arrival' },
          secretItem: () => 'classified',
          liveItem: () => 'now',
        },
      },
    });

    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: asyncCache,
          ttl: 60_000,
          session: req => req.headers.get('x-session') ?? null,
          includeExtensionMetadata: true,
        }),
      ],
    });

    const exec = async (query: string, session?: string) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (session) {
        headers['x-session'] = session;
      }
      const res = await yoga.fetch('http://localhost/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // Union members with conflicting key types (Book.code: Int! vs Movie.code: String!)
    const book = await exec(
      '{ search(kind: "book") { ... on Book { title } ... on Movie { title } } }',
    );
    expect(book.errors).toBeUndefined();
    expect(book.data).toEqual({ search: { title: 'Dune' } });
    expect(book.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });

    const movie = await exec(
      '{ search(kind: "movie") { ... on Book { title } ... on Movie { title } } }',
    );
    expect(movie.errors).toBeUndefined();
    expect(movie.data).toEqual({ search: { title: 'Arrival' } });
    expect(movie.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });

    await invalidateResponseCacheByTags(asyncCache, ['book-42']);
    expect(
      (await exec('{ search(kind: "book") { ... on Book { title } ... on Movie { title } } }'))
        .extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });
    expect(
      (await exec('{ search(kind: "movie") { ... on Book { title } ... on Movie { title } } }'))
        .extensions?.responseCache,
    ).toMatchObject({ hit: true });

    // Anonymous PRIVATE and maxAge: 0 must not write any tag index keys
    const anonSecret = await exec('{ secretItem }');
    expect(anonSecret.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    const live = await exec('{ liveItem }');
    expect(live.extensions?.responseCache).toMatchObject({ hit: false, didCache: false });
    expect(await asyncCache.getKeysByPrefix('response-cache:tag.secret:')).toEqual([]);
    expect(await asyncCache.getKeysByPrefix('response-cache:tag.live:')).toEqual([]);

    // Authenticated PRIVATE caches per session, and invalidateResponseCacheByTags evicts all sessions
    expect((await exec('{ secretItem }', 'sess-a')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect((await exec('{ secretItem }', 'sess-b')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect((await exec('{ secretItem }', 'sess-a')).extensions?.responseCache).toMatchObject({
      hit: true,
    });
    expect((await exec('{ secretItem }', 'sess-b')).extensions?.responseCache).toMatchObject({
      hit: true,
    });

    await invalidateResponseCacheByTags(asyncCache, ['secret']);
    expect((await exec('{ secretItem }', 'sess-a')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect((await exec('{ secretItem }', 'sess-b')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
  });
});
