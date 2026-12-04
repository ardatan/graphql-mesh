import type { ExecutionResult } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { createGatewayRuntime, useCustomFetch } from '@graphql-hive/gateway-runtime';
import { getUnifiedGraphGracefully } from '@graphql-mesh/fusion-composition';
import type { KeyValueCache } from '@graphql-mesh/types';
import { invalidateResponseCacheByTags } from '../src/index';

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

describe('Federation @cacheTag gateway propagation and session/union isolation', () => {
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
});
