/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (shared ceiling charges)', () => {
  it('a concrete refusal does not refund a shared interface charge another item used', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret: String }
        type B implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          nodes: () => [{ __typename: 'A' }, { __typename: 'B' }],
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const first = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } ... on B { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(first.data).toEqual({ nodes: [{ secret: null }, { secret: 'secret-b' }] });
    expect(first.errors?.[0]?.message).toBe('concrete denied');
    const later = await execute({
      schema: s,
      document: parse('{ nodes { ... on B { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('node denied');
  });

  it('a failed item does not refund a shared ceiling another item is still using', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKeyA = await rateLimitCacheKey('a', 'Node.secret');
    const nodeKeyB = await rateLimitCacheKey('b', 'Node.secret');
    const concreteKey = await rateLimitCacheKey('concrete-bucket', 'A.secret');
    const nodeReads = new Map<string, number>();
    let releaseFirstCommit!: () => void;
    const firstCommitGate = new Promise<void>(resolve => {
      releaseFirstCommit = resolve;
    });
    let releaseSecondCommit!: () => void;
    const secondCommitGate = new Promise<void>(resolve => {
      releaseSecondCommit = resolve;
    });
    let commitGets = 0;
    let firstCommitKey: string | undefined;
    let resolvePreviews!: () => void;
    const previewsReady = new Promise<void>(resolve => {
      resolvePreviews = resolve;
    });
    let resolveConcreteStarted!: () => void;
    const concreteStarted = new Promise<void>(resolve => {
      resolveConcreteStarted = resolve;
    });
    let resolveSiblingSettled!: () => void;
    const siblingSettled = new Promise<void>(resolve => {
      resolveSiblingSettled = resolve;
    });
    let failedSettlements = 0;
    let releaseSecret!: () => void;
    const secretGate = new Promise<void>(resolve => {
      releaseSecret = resolve;
    });
    let releaseConcrete!: () => void;
    const concreteGate = new Promise<void>(resolve => {
      releaseConcrete = resolve;
    });
    const wrapped = {
      get: async (key: string) => {
        if (key === nodeKeyA || key === nodeKeyB) {
          const reads = (nodeReads.get(key) ?? 0) + 1;
          nodeReads.set(key, reads);
          if ((nodeReads.get(nodeKeyA) ?? 0) >= 1 && (nodeReads.get(nodeKeyB) ?? 0) >= 1) {
            resolvePreviews();
          }
          // The first read is the preview. Hold commit reads until both items
          // have previewed, then let one commit through and fail the other.
          if (reads > 1) {
            commitGets += 1;
            if (commitGets === 1) {
              firstCommitKey = key;
              await firstCommitGate;
            } else {
              await secondCommitGate;
            }
          }
        }
        return cache.get(key);
      },
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (key === concreteKey) {
          // The node receipt is already recorded. Hold the successful item
          // here, before its shared use can settle.
          resolveConcreteStarted();
          await concreteGate;
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    let nodes = [
      { __typename: 'A', id: 'a' },
      { __typename: 'A', id: 'b' },
    ];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
        Query: {
          nodes: () => nodes,
        },
        A: {
          secret: async (parent: { id: string }) => {
            // Hold the successful item after its ceilings have committed and
            // the shared receipt is recorded.
            await secretGate;
            return `secret-${parent.id}`;
          },
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'concrete-bucket',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const secretField = (
      s.getType('A') as {
        getFields: () => Record<string, { resolve?: (...args: never[]) => unknown }>;
      }
    ).getFields().secret;
    const enforceSecret = secretField.resolve!;
    secretField.resolve = async (...args: never[]) => {
      try {
        return await enforceSecret(...args);
      } catch (error) {
        // The nested wrapper throws only after the failed item finishes
        // settling its shared use.
        if ((error as { message?: string }).message === 'node denied') {
          failedSettlements += 1;
          resolveSiblingSettled();
        }
        throw error;
      }
    };
    const pending = execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    await previewsReady;
    releaseFirstCommit();
    await concreteStarted;
    const siblingKey = firstCommitKey === nodeKeyA ? nodeKeyB : nodeKeyA;
    await cache.set(siblingKey, [Date.now()], { ttl: 60 });
    releaseSecondCommit();
    await siblingSettled;
    expect(failedSettlements).toBe(1);
    releaseConcrete();
    releaseSecret();
    const first = await pending;
    expect(first.errors?.some(error => error.message === 'node denied')).toBe(true);
    expect(
      first.data?.nodes?.filter((item: { secret?: string } | null) => item?.secret).length,
    ).toBe(1);
    // A fresh Node identity still shares the concrete ceiling charged above.
    nodes = [{ __typename: 'A', id: 'c' }];
    const later = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('concrete denied');
  });
});
