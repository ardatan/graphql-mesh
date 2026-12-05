import { parse } from 'graphql';
import { createSchema } from 'graphql-yoga';
import {
  buildSubgraphEntityCacheKey,
  createEntityCacheSubgraphHook,
  ENTITY_CACHE_ID_PREFIX,
} from '../../src/cache-tag/entity-cache';
import { getCacheTagEntryId } from '../../src/cache-tag/storage';
import { invalidateResponseCacheByTags } from '../../src/index';
import { createMemoryCache } from '../helpers/memory-cache';

describe('Federation @cacheTag opt-in per-subgraph entity cache', () => {
  it('builds stable entity cache keys and caches subgraph results with static tags', async () => {
    const document = parse('{ product { id name } }');
    const keyA = buildSubgraphEntityCacheKey({
      subgraphName: 'products',
      document,
      variables: { id: '1' },
      operationName: null,
    });
    const keyB = buildSubgraphEntityCacheKey({
      subgraphName: 'products',
      document,
      variables: { id: '1' },
      operationName: null,
    });
    const keyC = buildSubgraphEntityCacheKey({
      subgraphName: 'products',
      document,
      variables: { id: '2' },
      operationName: null,
    });
    expect(keyA).toBe(keyB);
    expect(keyA.startsWith(`${ENTITY_CACHE_ID_PREFIX}products:`)).toBe(true);
    expect(keyA).not.toBe(keyC);

    const cache = createMemoryCache();
    const schema = createSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT
        type Product @cacheTag(format: "product-static") {
          id: ID!
          name: String!
        }
        type Query {
          product: Product!
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: '1', name: 'Widget' }),
        },
      },
    });

    let executeCount = 0;
    const hook = createEntityCacheSubgraphHook({
      meshCache: cache,
      ttlMs: 60_000,
      enabled: true,
    })!;

    const runOnce = async () => {
      let executorResult: unknown;
      await hook({
        subgraph: schema,
        subgraphName: 'products',
        executionRequest: { document, variables: null, operationName: null },
        setExecutor(executor) {
          executorResult = executor({});
        },
        executor: () => {
          executeCount++;
          return { data: { product: { id: '1', name: 'Widget' } } };
        },
      });
      return executorResult;
    };

    const first = await runOnce();
    expect(first).toEqual({ data: { product: { id: '1', name: 'Widget' } } });
    expect(executeCount).toBe(1);
    expect(await cache.getKeysByPrefix(`response-cache:${ENTITY_CACHE_ID_PREFIX}`)).toHaveLength(1);
    expect(
      await cache.getKeysByPrefix(`response-cache:fwd:${getCacheTagEntryId('product-static')}:`),
    ).toHaveLength(1);

    const second = await runOnce();
    expect(second).toEqual({ data: { product: { id: '1', name: 'Widget' } } });
    expect(executeCount).toBe(1);

    await invalidateResponseCacheByTags(cache, ['product-static']);
    expect(await cache.getKeysByPrefix(`response-cache:${ENTITY_CACHE_ID_PREFIX}`)).toEqual([]);

    await runOnce();
    expect(executeCount).toBe(2);
  });

  it('returns undefined when entityCache is disabled', () => {
    expect(
      createEntityCacheSubgraphHook({
        meshCache: createMemoryCache(),
        ttlMs: 60_000,
        enabled: false,
      }),
    ).toBeUndefined();
  });
});
