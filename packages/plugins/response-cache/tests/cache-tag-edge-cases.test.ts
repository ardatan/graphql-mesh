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

describe('Federation @cacheTag edge cases', () => {
  it('handles cyclic entity keys, client __cacheTagKey_ aliases, __proto__ aliases, aliased empty lists, and Query interface fragments', async () => {
    let emptyCalls = 0;
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        interface Catalog {
          catalogItems: [String!]!
        }

        type A @cacheTag(format: "a-{$key.b.id}") {
          id: ID!
          label: String!
          b: B!
        }

        type B @cacheTag(format: "b-{$key.a.id}") {
          id: ID!
          a: A!
        }

        type Product @cacheTag(format: "product") {
          id: ID!
          name: String!
        }

        type tag {
          id: ID!
          color: String!
        }

        type Query implements Catalog {
          a: A!
          emptyProducts: [Product!]!
          catalogItems: [String!]! @cacheTag(format: "catalog-list")
          byOptional(id: String!): String @cacheTag(format: "{$args.id}")
          tagEntity: tag!
        }
      `,
      resolvers: {
        Query: {
          a: () => {
            const a: Record<string, unknown> = { id: 'A1', label: 'alpha' };
            const b: Record<string, unknown> = { id: 'B1', a };
            a.b = b;
            return a;
          },
          emptyProducts: () => {
            emptyCalls++;
            return [];
          },
          catalogItems: () => ['x'],
          byOptional: (_: unknown, { id }: { id: string }) => `val:${id}`,
          tagEntity: () => ({ id: 'blue', color: 'blue' }),
        },
      },
    });

    const cache = createMemoryCache();
    const yoga = createYoga({
      schema,
      plugins: [useMeshResponseCache({ cache, ttl: 60_000, includeExtensionMetadata: true })],
    });

    const exec = async (query: string) => {
      const res = await yoga.fetch('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as ExecutionResult;
    };

    // Cyclic entity keys terminate cleanly, client __cacheTagKey_ and __proto__ aliases stay intact
    const cyclic = await exec('{ a { __cacheTagKey_label: label __proto__: label } }');
    expect(cyclic.errors).toBeUndefined();
    expect((cyclic.data as any).a.__cacheTagKey_label).toBe('alpha');
    expect(Object.prototype.hasOwnProperty.call((cyclic.data as any).a, '__proto__')).toBe(true);
    expect((cyclic.data as any).a.__proto__).toBe('alpha');
    expect(cyclic.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    await invalidateResponseCacheByTags(cache, ['a-B1']);
    expect(
      (await exec('{ a { __cacheTagKey_label: label __proto__: label } }')).extensions
        ?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });

    // Aliased empty list looks up static tag by schema field name (Query.emptyProducts)
    const emptyAliased = await exec('{ related: emptyProducts { name } }');
    expect(emptyAliased.data).toEqual({ related: [] });
    expect((await exec('{ related: emptyProducts { name } }')).extensions?.responseCache).toEqual(
      expect.objectContaining({ hit: true }),
    );
    await invalidateResponseCacheByTags(cache, ['product']);
    expect((await exec('{ related: emptyProducts { name } }')).extensions?.responseCache).toEqual(
      expect.objectContaining({ hit: false, didCache: true }),
    );
    expect(emptyCalls).toBe(2);

    // Inline and named fragments on interfaces implemented by Query collect Query field tags
    const ifaceInline = await exec('{ ... on Catalog { catalogItems } }');
    expect(ifaceInline.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    const ifaceNamed = await exec(
      'query { ...CatFields } fragment CatFields on Catalog { catalogItems }',
    );
    expect(ifaceNamed.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
    await invalidateResponseCacheByTags(cache, ['catalog-list']);
    expect((await exec('{ ... on Catalog { catalogItems } }')).extensions?.responseCache).toEqual(
      expect.objectContaining({ hit: false, didCache: true }),
    );
    expect(
      (await exec('query { ...CatFields } fragment CatFields on Catalog { catalogItems }'))
        .extensions?.responseCache,
    ).toEqual(expect.objectContaining({ hit: false, didCache: true }));

    // Empty rendered tag is consistently skipped (not indexed)
    await exec('{ byOptional(id: "") }');
    expect(await cache.getKeysByPrefix('response-cache:$tag.:')).toEqual([]);

    // Disjoint $tag. namespace: invalidating tag "blue" does not evict entity `type tag` with id "blue"
    expect((await exec('{ tagEntity { id color } }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    await invalidateResponseCacheByTags(cache, ['blue']);
    expect((await exec('{ tagEntity { id color } }')).extensions?.responseCache).toMatchObject({
      hit: true,
    });
  });

  it('encodes lone UTF-16 surrogates safely, preserves forward index on payload delete failure, and does not mask committed mutations on invalidation errors', async () => {
    const store = new Map<string, unknown>();
    let failPayloadDeleteOnce = true;
    let failLookupForMutation = false;

    const flakyCache: KeyValueCache = {
      async get(key) {
        return store.get(key) as any;
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        if (
          failPayloadDeleteOnce &&
          key.startsWith('response-cache:') &&
          !key.includes('$tag.') &&
          key.split(':').length === 2
        ) {
          failPayloadDeleteOnce = false;
          throw new Error('transient payload delete failure');
        }
        return store.delete(key);
      },
      async getKeysByPrefix(prefix) {
        if (failLookupForMutation && prefix.includes('$tag.')) {
          throw new Error('cache backend unavailable');
        }
        return [...store.keys()].filter(key => key.startsWith(prefix));
      },
    };

    let currentTitle = 'v1';
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        type Item @cacheTag(format: "item-{$key.id}") {
          id: String!
          title: String!
        }

        type Query {
          item(id: String!): Item!
        }

        type Mutation {
          updateItem(id: String!, title: String!): Item!
        }
      `,
      resolvers: {
        Query: {
          item: (_: unknown, { id }: { id: string }) => ({ id, title: currentTitle }),
        },
        Mutation: {
          updateItem: (_: unknown, { id, title }: { id: string; title: string }) => {
            currentTitle = title;
            return { id, title };
          },
        },
      },
    });

    const loggedErrors: unknown[] = [];
    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: flakyCache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          log: { error: (...args: unknown[]) => loggedErrors.push(args) } as any,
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

    // Lone UTF-16 surrogate in tag does not throw URIError and invalidates cleanly on retry
    const loneSurrogateId = 'bad-\uD800-id';
    const first = await exec('query ($id: String!) { item(id: $id) { title } }', {
      id: loneSurrogateId,
    });
    expect(first.errors).toBeUndefined();
    expect(first.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });

    // First invalidation fails on payload delete -> forward index remains intact
    await expect(
      invalidateResponseCacheByTags(flakyCache, [`item-${loneSurrogateId}`]),
    ).rejects.toThrow('transient payload delete failure');
    expect(
      (await exec('query ($id: String!) { item(id: $id) { title } }', { id: loneSurrogateId }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: true });

    // Retry finds the preserved forward index and evicts the payload
    await invalidateResponseCacheByTags(flakyCache, [`item-${loneSurrogateId}`]);
    expect(
      (await exec('query ($id: String!) { item(id: $id) { title } }', { id: loneSurrogateId }))
        .extensions?.responseCache,
    ).toMatchObject({ hit: false, didCache: true });

    // Invalidation error after a committed mutation is logged and never masks the mutation result
    failLookupForMutation = true;
    const mut = await exec('mutation { updateItem(id: "ok", title: "v2") { title } }');
    expect(mut.errors).toBeUndefined();
    expect(mut.data).toEqual({ updateItem: { title: 'v2' } });
    expect(loggedErrors.length).toBeGreaterThan(0);
  });
});
