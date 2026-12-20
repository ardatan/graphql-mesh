/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (layered ceilings)', () => {
  it('a concrete refusal does not debit a parent-dependent interface ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { id: ID!, secret: String }
        type B implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A', id: 'same' }),
          b: () => ({ __typename: 'B', id: 'same' }),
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
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'b limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
  });

  it('a concrete refusal does not debit a static interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { secret: String }
        type B implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A' }),
          b: () => ({ __typename: 'B' }),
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
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
  });

  it('a rejected parent-dependent attempt stays in the bucket', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User! }
        type User { id: ID!, secret: String }
      `,
      resolvers: {
        Query: { user: () => ({ id: 'a' }) },
        User: { secret: () => 'secret' },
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
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const run = async () =>
      execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    expect(await run()).toEqual({ data: { user: { secret: 'secret' } } });
    expect((await run()).errors?.[0]?.message).toBe('user limited');
    const keys = (await cache.getKeysByPrefix('rate-limit:')).filter(
      key => !key.endsWith(':pending-index') && !key.includes(':pending:'),
    );
    const stamps = ((await cache.get(keys[0]!)) as unknown[] | undefined) ?? [];
    expect(stamps.length).toBeGreaterThan(1);
  });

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

  it('a refunded preview admission is not reused by the next list item', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-preview', 'Node.secret');
    let nodeReads = 0;
    const wrapped = {
      get: async (key: string) => {
        // The first Node preview sees a full bucket. The consume that follows
        // sees capacity again, so that unexpected admit must be refunded
        // without leaving a reusable admission.
        if (key === nodeKey && nodeReads === 0) {
          nodeReads += 1;
          return [Date.now()];
        }
        if (key === nodeKey) {
          nodeReads += 1;
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
        Query: { nodes: () => [{ __typename: 'A' }, { __typename: 'A' }] },
        A: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'node-preview',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: 'concrete-preview',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const first = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(first.errors?.some(error => error.message === 'node denied')).toBe(true);
    expect(
      first.data?.nodes?.some((item: { secret?: string } | null) => item?.secret === 'secret-a'),
    ).toBe(true);
    const later = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('node denied');
    expect(nodeReads).toBeGreaterThan(1);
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
        // The failed sibling writes a second Node timestamp after its commit
        // sees the filled bucket. Settlement runs after that write.
        if (
          firstCommitKey &&
          key !== firstCommitKey &&
          (key === nodeKeyA || key === nodeKeyB) &&
          Array.isArray(value) &&
          value.length >= 2
        ) {
          resolveSiblingSettled();
        }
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
    // The rejection write finishes before the failed item settles its shared
    // use. Let that settlement run while the successful item is still held.
    await new Promise<void>(resolve => {
      setImmediate(resolve);
    });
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

  it('does not keep a concrete debit when the interface ceiling refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { user: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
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
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'user-bucket',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ user { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    expect(await cache.get(userKey)).toBeUndefined();
  });

  it('counts an interface preflight rejection toward the next window', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
        User: { secret: () => 'secret-a' },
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
              ttl: 180,
              identifier: 'iface-reject',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 180,
              identifier: 'user-reject',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const first = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(first.data).toEqual({ node: { secret: 'secret-a' } });
    await new Promise(resolve => setTimeout(resolve, 120));
    const rejected = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(rejected.errors?.[0]?.message).toBe('node denied');
    // The first hit has expired, but the rejected attempt is still inside the window.
    await new Promise(resolve => setTimeout(resolve, 100));
    const afterExpiry = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(afterExpiry.errors?.[0]?.message).toBe('node denied');
  });

  it('does not debit one interface ceiling when another interface refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { secret: String }
        interface B { secret: String }
        type Query { node: B! }
        type T implements A & B { secret: String }
      `,
      resolvers: {
        B: { __resolveType: () => 'T' },
        A: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T' }) },
        T: { secret: () => 'secret-t' },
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
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'b-bucket',
              message: 'b denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('a denied');
    const later = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('a denied');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    expect(await cache.get(bKey)).toBeUndefined();
  });

  it('refunds an earlier ceiling debit when a later check throws', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('throw-node', 'Node.secret');
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== nodeKey &&
          key !== `${nodeKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('concrete cache failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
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
              identifier: 'throw-node',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('concrete cache failed');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
  });

  it('refunds a parent-dependent admit after a refused preview', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('u1', 'Node.secret');
    let nodeGets = 0;
    const wrapped = {
      get: async (key: string) => {
        if (key === nodeKey) {
          nodeGets += 1;
          if (nodeGets === 1) {
            return [Date.now()];
          }
          // Capacity returns after the refused preview and before the
          // accounting write.
          await cache.set(nodeKey, [], { ttl: 60 });
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as InMemoryLRUCache,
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
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: 'user-bucket',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
  });

  it('settles later shared keys when one refund throws', async () => {
    using cache = new InMemoryLRUCache();
    const aKey = await rateLimitCacheKey('a-bucket', 'A.secret');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    let aRefundFailed = false;
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== aKey &&
          key !== bKey &&
          key !== `${aKey}:refunds` &&
          key !== `${bKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('user cache failed');
        }
        if (key === `${aKey}:refunds`) {
          aRefundFailed = true;
          throw new Error('refund failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { id: ID!, secret: String }
        interface B { id: ID!, secret: String }
        type Query { node: B! }
        type T implements A & B { id: ID!, secret: String }
      `,
      resolvers: {
        A: { __resolveType: () => 'T' },
        B: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T', id: 't1' }) },
        T: { secret: () => 'secret-t' },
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
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'b-bucket',
              message: 'b denied',
            },
            {
              type: 'T',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 't denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(aRefundFailed).toBe(true);
    expect(await effectiveBucket(cache, bKey)).toEqual([]);
  });

  it('keeps a peer admission when a portable refund races the next write', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-bucket', 'Node.secret');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    const peerStamp = Date.now();
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (key === userKey && Array.isArray(value) && value.length > 0) {
          throw new Error('user cache failed');
        }
        if (key === `${nodeKey}:refunds`) {
          const current = ((await cache.get(nodeKey)) as number[] | undefined) ?? [];
          await cache.set(nodeKey, [...current, peerStamp], options);
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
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
              identifier: 'node-bucket',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'user-bucket',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(
      (((await cache.get(nodeKey)) as Array<number | { t: number }> | undefined) ?? []).map(
        entry => (typeof entry === 'number' ? entry : entry.t),
      ),
    ).toContain(peerStamp);
  });
});
