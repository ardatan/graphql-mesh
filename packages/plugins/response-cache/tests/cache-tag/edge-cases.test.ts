import type { ExecutionResult } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type { KeyValueCache } from '@graphql-mesh/types';
import { invalidateResponseCacheByEntities } from '../../src/cache-tag/invalidate';
import { getCacheTagEntryId } from '../../src/cache-tag/storage';
import { writeResponseCacheEntry } from '../../src/cache-tag/write';
import useMeshResponseCache, { invalidateResponseCacheByTags } from '../../src/index';
import { createMemoryCache } from '../helpers/memory-cache';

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
    const emptyTagResult = await exec('{ byOptional(id: "") }');
    expect(emptyTagResult.data).toEqual({ byOptional: 'val:' });
    expect(emptyTagResult.extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(await cache.getKeysByPrefix('response-cache:fwd:$tag.:')).toEqual([]);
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

  it('does not wipe index entries of a replacement response written during async invalidation', async () => {
    const store = new Map<string, unknown>();
    let afterPayloadDelete: (() => Promise<void>) | null = null;

    const asyncCache: KeyValueCache = {
      async get(key) {
        return store.get(key) as any;
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        const removed = store.delete(key);
        if (
          afterPayloadDelete &&
          key.startsWith('response-cache:') &&
          !key.includes('$tag.') &&
          key.split(':').length === 2
        ) {
          await afterPayloadDelete();
        }
        return removed;
      },
      async getKeysByPrefix(prefix) {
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
      `,
      resolvers: {
        Query: {
          item: (_: unknown, { id }: { id: string }) => ({ id, title: currentTitle }),
        },
      },
    });

    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: asyncCache,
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

    const query = 'query ($id: String!) { item(id: $id) { title } }';
    const variables = { id: 'race' };

    expect((await exec(query, variables)).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });

    const tagEntryId = '$tag.item-race';
    const forwardPrefix = `response-cache:fwd:${tagEntryId}:`;
    const forwardKeysBefore = await asyncCache.getKeysByPrefix(forwardPrefix);
    expect(forwardKeysBefore).toHaveLength(1);
    const beforeKey = forwardKeysBefore[0];
    const beforeSuffix = beforeKey.slice(forwardPrefix.length);
    expect(beforeSuffix.includes('::')).toBe(true);
    const responseId = beforeSuffix.slice(0, beforeSuffix.lastIndexOf('::'));
    const ownerBefore = beforeSuffix.slice(beforeSuffix.lastIndexOf('::') + 2);
    expect(ownerBefore.length).toBeGreaterThan(0);

    // While invalidation has deleted the payload but not yet cleaned indexes, refill the same
    // responseId so cleanup would otherwise wipe the replacement's indexes.
    afterPayloadDelete = async () => {
      currentTitle = 'v2';
      expect((await exec(query, variables)).extensions?.responseCache).toMatchObject({
        hit: false,
        didCache: true,
      });
    };

    await invalidateResponseCacheByTags(asyncCache, ['item-race']);
    afterPayloadDelete = null;

    const forwardKeysAfter = await asyncCache.getKeysByPrefix(forwardPrefix);
    expect(forwardKeysAfter).toHaveLength(1);
    expect(forwardKeysAfter[0]).not.toBe(beforeKey);
    expect(forwardKeysAfter[0].startsWith(`${forwardPrefix}${responseId}::`)).toBe(true);
    const ownerAfter = forwardKeysAfter[0].slice(`${forwardPrefix}${responseId}::`.length);
    expect(ownerAfter).not.toBe(ownerBefore);

    expect((await exec(query, variables)).extensions?.responseCache).toMatchObject({
      hit: true,
    });
    expect((await exec(query, variables)).data).toEqual({ item: { title: 'v2' } });

    // Replacement remains discoverable for a subsequent tag invalidation
    await invalidateResponseCacheByTags(asyncCache, ['item-race']);
    expect((await exec(query, variables)).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
  });

  it('still indexes tags on a later write after a synchronous payload set failure', async () => {
    const store = new Map<string, unknown>();
    let failPayloadOnce = true;

    const flakyCache: KeyValueCache = {
      get(key) {
        return store.get(key) as any;
      },
      set(key, value) {
        if (
          failPayloadOnce &&
          key.startsWith('response-cache:') &&
          !key.includes('$tag.') &&
          key.split(':').length === 2
        ) {
          failPayloadOnce = false;
          throw new Error('sync payload write failure');
        }
        store.set(key, value);
      },
      delete(key) {
        return store.delete(key);
      },
      getKeysByPrefix(prefix) {
        return [...store.keys()].filter(key => key.startsWith(prefix));
      },
    };

    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT
        type Query {
          hello: String! @cacheTag(format: "hello")
        }
      `,
      resolvers: {
        Query: {
          hello: () => 'hi',
        },
      },
    });

    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache: flakyCache,
          ttl: 60_000,
          includeExtensionMetadata: true,
        }),
      ],
    });

    const exec = async () => {
      const res = await yoga.fetch('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ hello }' }),
      });
      return { status: res.status, body: (await res.json()) as ExecutionResult };
    };

    // Expected sync throw is asserted below; mute host console noise in CI.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const first = await exec();
      expect(
        first.status === 500 ||
          first.body.errors?.some(e => String(e.message).includes('sync payload write failure')),
      ).toBe(true);

      const second = await exec();
      expect(second.status).toBe(200);
      expect(second.body.errors).toBeUndefined();
      expect(second.body.extensions?.responseCache).toMatchObject({ hit: false, didCache: true });
      const tagKeys = await flakyCache.getKeysByPrefix('response-cache:fwd:$tag.hello:');
      expect(tagKeys.length).toBeGreaterThan(0);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('invalidates custom response IDs that contain :: and keeps delimiter-free IDs working', async () => {
    const cache = createMemoryCache();
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT
        type Query {
          catalog: String! @cacheTag(format: "blue")
          plain: String! @cacheTag(format: "plain-tag")
        }
      `,
      resolvers: {
        Query: {
          catalog: () => 'catalog-data',
          plain: () => 'plain-data',
        },
      },
    });

    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          buildResponseCacheKey: async ({ documentString }) =>
            documentString.includes('catalog') ? 'catalog::latest' : 'catalog',
        }),
      ],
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

    expect((await exec('{ catalog }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(await cache.get('response-cache:catalog::latest')).toBeTruthy();
    const catalogForward = await cache.getKeysByPrefix('response-cache:fwd:$tag.blue:');
    expect(catalogForward).toHaveLength(1);
    expect(catalogForward[0]).toContain('catalog::latest::');

    await invalidateResponseCacheByTags(cache, ['blue']);
    expect(await cache.get('response-cache:catalog::latest')).toBeUndefined();
    expect(await cache.getKeysByPrefix('response-cache:fwd:$tag.blue:')).toEqual([]);

    expect((await exec('{ plain }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(await cache.get('response-cache:catalog')).toBeTruthy();
    await invalidateResponseCacheByTags(cache, ['plain-tag']);
    expect(await cache.get('response-cache:catalog')).toBeUndefined();
  });

  it('does not treat custom response payloads under $tag.* as legacy tag indexes', async () => {
    const cache = createMemoryCache();
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT
        type Query {
          tagged: String! @cacheTag(format: "blue")
          untagged: String!
        }
      `,
      resolvers: {
        Query: {
          tagged: () => 'tagged-data',
          untagged: () => 'untagged-data',
        },
      },
    });

    const yoga = createYoga({
      schema,
      plugins: [
        useMeshResponseCache({
          cache,
          ttl: 60_000,
          includeExtensionMetadata: true,
          buildResponseCacheKey: async ({ documentString }) =>
            documentString.includes('untagged') ? '$tag.blue:catalog' : 'normal-tagged',
        }),
      ],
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

    expect((await exec('{ untagged }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(await cache.get('response-cache:$tag.blue:catalog')).toBeTruthy();

    expect((await exec('{ tagged }')).extensions?.responseCache).toMatchObject({
      hit: false,
      didCache: true,
    });
    expect(await cache.getKeysByPrefix('response-cache:fwd:$tag.blue:')).toHaveLength(1);

    await invalidateResponseCacheByTags(cache, ['blue']);
    // Tagged payload is gone; custom response ID that only looks like a legacy tag index remains.
    expect(await cache.get('response-cache:normal-tagged')).toBeUndefined();
    expect(await cache.get('response-cache:$tag.blue:catalog')).toBeTruthy();
    expect((await exec('{ untagged }')).extensions?.responseCache).toMatchObject({ hit: true });
  });

  it('invalidates typename-only entities indexed as Typename.undefined and preserves indexes when payload delete fails', async () => {
    const store = new Map<string, unknown>();
    let failPayloadDelete = false;
    const cache: KeyValueCache = {
      get(key) {
        return store.get(key) as any;
      },
      set(key, value) {
        store.set(key, value);
      },
      delete(key) {
        if (failPayloadDelete && key === 'response-cache:typename-only') {
          return false;
        }
        return store.delete(key);
      },
      getKeysByPrefix(prefix) {
        return [...store.keys()].filter(key => key.startsWith(prefix));
      },
    };

    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'typename-only',
      data: { data: { ok: true } },
      entities: [{ typename: 'Item' }],
      ttl: 60_000,
    });
    const forwardBefore = await cache.getKeysByPrefix('response-cache:fwd:Item.undefined:');
    expect(forwardBefore).toHaveLength(1);
    expect(await cache.get('response-cache:typename-only')).toBeTruthy();

    failPayloadDelete = true;
    expect(() => invalidateResponseCacheByEntities(cache, [{ typename: 'Item' }])).toThrow(
      /preserving forward indexes/,
    );
    expect(await cache.get('response-cache:typename-only')).toBeTruthy();
    expect(await cache.getKeysByPrefix('response-cache:fwd:Item.undefined:')).toEqual(
      forwardBefore,
    );

    failPayloadDelete = false;
    await invalidateResponseCacheByEntities(cache, [{ typename: 'Item' }]);
    expect(await cache.get('response-cache:typename-only')).toBeUndefined();
    expect(await cache.getKeysByPrefix('response-cache:fwd:Item.undefined:')).toEqual([]);

    // Payload write rejection keeps indexes so a silently stored payload stays discoverable.
    let failPayloadWrite = true;
    const pending = new Map<string, Set<string>>([['roll-me', new Set(['rollback-tag'])]]);
    const rollingStore = new Map<string, unknown>();
    const rollingCache: KeyValueCache = {
      get(key) {
        return rollingStore.get(key) as any;
      },
      set(key, value) {
        if (failPayloadWrite && key === 'response-cache:roll-me') {
          // Simulate a lost reply after the backend accepted the write.
          rollingStore.set(key, value);
          failPayloadWrite = false;
          return Promise.reject(new Error('payload write rejected'));
        }
        rollingStore.set(key, value);
      },
      delete(key) {
        return rollingStore.delete(key);
      },
      getKeysByPrefix(prefix) {
        return [...rollingStore.keys()].filter(key => key.startsWith(prefix));
      },
    };
    await expect(
      writeResponseCacheEntry({
        meshCache: rollingCache,
        responseId: 'roll-me',
        data: { data: { ok: true } },
        entities: [],
        ttl: 60_000,
        pendingTagsByCacheKey: pending,
      }),
    ).rejects.toThrow('payload write rejected');
    expect(await rollingCache.get('response-cache:roll-me')).toBeTruthy();
    const rollbackForward = await rollingCache.getKeysByPrefix(
      `response-cache:fwd:${getCacheTagEntryId('rollback-tag')}:`,
    );
    expect(rollbackForward).toHaveLength(1);
    await invalidateResponseCacheByTags(rollingCache, ['rollback-tag']);
    expect(await rollingCache.get('response-cache:roll-me')).toBeUndefined();
    expect(
      await rollingCache.getKeysByPrefix(
        `response-cache:fwd:${getCacheTagEntryId('rollback-tag')}:`,
      ),
    ).toEqual([]);
  });

  it('encodes entity ids, binds generations, verifies forward payloads, and accepts empty owned response ids', async () => {
    const store = new Map<string, unknown>();
    const cache: KeyValueCache = {
      get(key) {
        return store.get(key) as any;
      },
      set(key, value) {
        store.set(key, value);
      },
      delete(key) {
        return store.delete(key);
      },
      getKeysByPrefix(prefix) {
        return [...store.keys()].filter(key => key.startsWith(prefix));
      },
    };

    // Encoded entity id: Product.a must not match Product.a%3Ab:...
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'c',
      data: { data: { product: true } },
      entities: [{ typename: 'Product', id: 'a:b' }],
      ttl: 60_000,
    });
    expect(await cache.getKeysByPrefix('response-cache:fwd:Product.a:')).toEqual([]);
    expect(await cache.getKeysByPrefix('response-cache:fwd:Product.a%3Ab:')).toHaveLength(1);
    await invalidateResponseCacheByEntities(cache, [{ typename: 'Product', id: 'a' }]);
    expect(await cache.get('response-cache:c')).toBeTruthy();
    await invalidateResponseCacheByEntities(cache, [{ typename: 'Product', id: 'a:b' }]);
    expect(await cache.get('response-cache:c')).toBeUndefined();

    // Pre-upgrade empty {} entity marker under the legacy forward key stays invalidatable.
    store.set('response-cache:Item.1:legacy-catalog', {});
    store.set('response-cache:legacy-catalog', { data: { item: 1 } });
    await invalidateResponseCacheByEntities(cache, [{ typename: 'Item', id: 1 }]);
    expect(await cache.get('response-cache:legacy-catalog')).toBeUndefined();
    expect(await cache.get('response-cache:Item.1:legacy-catalog')).toBeUndefined();

    // Custom payload keys that pass owner / namespaced prefix checks are not deletion targets.
    store.set('response-cache:$tag.blue:catalog::suffix', { data: { decoy: true } });
    store.set('response-cache:fwd:$tag.blue:catalog::suffix', { data: { decoyFwd: true } });
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'real-blue',
      data: { data: { ok: true } },
      entities: [],
      ttl: 60_000,
      pendingTagsByCacheKey: new Map([['real-blue', new Set(['blue'])]]),
    });
    await invalidateResponseCacheByTags(cache, ['blue']);
    expect(await cache.get('response-cache:real-blue')).toBeUndefined();
    expect(await cache.get('response-cache:$tag.blue:catalog::suffix')).toBeTruthy();
    expect(await cache.get('response-cache:fwd:$tag.blue:catalog::suffix')).toBeTruthy();
    expect(await cache.get('response-cache:catalog')).toBeUndefined();

    // Retired tag indexes must not evict a newer payload at the same response id.
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'shared',
      data: { data: { gen: 'A' } },
      entities: [],
      ttl: 60_000,
      pendingTagsByCacheKey: new Map([['shared', new Set(['blue'])]]),
    });
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'shared',
      data: { data: { gen: 'B' } },
      entities: [],
      ttl: 60_000,
      pendingTagsByCacheKey: new Map([['shared', new Set(['green'])]]),
    });
    // Write B does not remove write A's blue indexes (TTL-slack leftover scenario).
    expect(
      (await cache.getKeysByPrefix(`response-cache:fwd:${getCacheTagEntryId('blue')}:`)).filter(
        key => key.includes(':shared::'),
      ),
    ).toHaveLength(1);
    await invalidateResponseCacheByTags(cache, ['blue']);
    expect(await cache.get('response-cache:shared')).toEqual({ data: { gen: 'B' } });
    await invalidateResponseCacheByTags(cache, ['green']);
    expect(await cache.get('response-cache:shared')).toBeUndefined();

    // Empty response id with an owned index remains invalidatable.
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: '',
      data: { data: { empty: true } },
      entities: [],
      ttl: 60_000,
      pendingTagsByCacheKey: new Map([['', new Set(['empty-tag'])]]),
    });
    expect(await cache.get('response-cache:')).toBeTruthy();
    await invalidateResponseCacheByTags(cache, ['empty-tag']);
    expect(await cache.get('response-cache:')).toBeUndefined();

    // Failed secondary delete (false + key still present) preserves matched forward keys.
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'secondary-fail',
      data: { data: { ok: true } },
      entities: [{ typename: 'Widget', id: '1' }],
      ttl: 60_000,
    });
    const widgetForward = await cache.getKeysByPrefix('response-cache:fwd:Widget.1:');
    expect(widgetForward).toHaveLength(1);
    const blocked = new Set<string>();
    for (const key of await cache.getKeysByPrefix('response-cache:rev:secondary-fail:')) {
      blocked.add(key);
    }
    const originalDelete = cache.delete.bind(cache);
    cache.delete = async (key: string) => {
      if (blocked.has(key)) {
        return false;
      }
      return originalDelete(key);
    };
    await expect(
      Promise.resolve(invalidateResponseCacheByEntities(cache, [{ typename: 'Widget', id: '1' }])),
    ).rejects.toThrow(/Failed to delete cache key/);
    expect(await cache.getKeysByPrefix('response-cache:fwd:Widget.1:')).toEqual(widgetForward);
  });
});
