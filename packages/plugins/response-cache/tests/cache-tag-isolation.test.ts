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

describe('Federation @cacheTag isolation, sessions, and mutation toggles', () => {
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
    expect(await asyncCache.getKeysByPrefix('response-cache:fwd:$tag.secret:')).toEqual([]);
    expect(await asyncCache.getKeysByPrefix('response-cache:fwd:$tag.live:')).toEqual([]);
    expect(await asyncCache.getKeysByPrefix('response-cache:$tag.secret:')).toEqual([]);
    expect(await asyncCache.getKeysByPrefix('response-cache:$tag.live:')).toEqual([]);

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
