import type { ExecutionResult } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type { KeyValueCache } from '@graphql-mesh/types';
import useMeshResponseCache, { invalidateResponseCacheByTags } from '../src/index';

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
});
