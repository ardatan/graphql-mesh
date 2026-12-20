/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (pending recovery)', () => {
  it('refunds an abandoned debit after its recovery lease expires', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('recover-node', 'Query.foo');
    const stamp = Date.now();
    await cache.set(nodeKey, [stamp], { ttl: 60 });
    await cache.set(
      `${nodeKey}:pending:abandoned`,
      {
        receipt: {
          cacheKey: nodeKey,
          bucket: 'recover',
          windowMs: 60_000,
          timestamp: stamp,
          cost: 1,
          pendingId: 'abandoned',
        },
        expiresAt: Date.now() - 1,
      },
      { ttl: 60 },
    );
    await cache.set(`${nodeKey}:pending-index`, ['abandoned'], { ttl: 60 });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: 'recover-node',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'bar' } });
    expect(await effectiveBucket(cache, nodeKey)).toHaveLength(1);
    expect(await cache.get(`${nodeKey}:pending:abandoned`)).toBeUndefined();
  });

  it('keeps pending index entries from concurrent limiter instances', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('shared-index', 'Query.foo', 120_000);
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered = 0;
    let bothEntered!: () => void;
    const enteredGate = new Promise<void>(resolve => {
      bothEntered = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: {
        Query: {
          foo: async () => {
            entered += 1;
            if (entered === 2) {
              bothEntered();
            }
            await held;
            return 'bar';
          },
        },
      },
    });
    const run = async () => {
      const getEnveloped = envelop({
        plugins: [
          graphQLEnginePlugin,
          useSchema(schema),
          useMeshRateLimit({
            cache,
            config: [
              {
                type: 'Query',
                field: 'foo',
                max: 5,
                ttl: 120_000,
                identifier: 'shared-index',
              },
            ],
          }),
        ],
      });
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    const first = run();
    const second = run();
    await enteredGate;
    expect(await cache.getKeysByPrefix(`${nodeKey}:pending-index:`)).toHaveLength(2);
    release();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await second).toEqual({ data: { foo: 'bar' } });
    expect(await cache.getKeysByPrefix(`${nodeKey}:pending-index:`)).toHaveLength(0);
  });

  it('keeps the remaining pending index entry for the quota window', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('index-ttl', 'Query.foo', 120_000);
    const writes: Array<{ key: string; ttl?: number }> = [];
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        writes.push({ key, ttl: options?.ttl });
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const holds = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let started = 0;
    let bothStarted!: () => void;
    const startedGate = new Promise<void>(resolve => {
      bothStarted = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: {
        Query: {
          foo: async () => {
            const hold = holds[started]!;
            started += 1;
            if (started === 2) {
              bothStarted();
            }
            await hold.promise;
            return 'bar';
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
              type: 'Query',
              field: 'foo',
              max: 5,
              ttl: 120_000,
              identifier: 'index-ttl',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    const first = run();
    const second = run();
    await startedGate;
    const markers = await cache.getKeysByPrefix(`${nodeKey}:pending-index:`);
    expect(markers).toHaveLength(2);
    holds[0]!.resolve();
    await Promise.race([first, second]);
    const remaining = await cache.getKeysByPrefix(`${nodeKey}:pending-index:`);
    expect(remaining).toHaveLength(1);
    expect(
      writes.filter(write => write.key === remaining[0]).every(write => (write.ttl ?? 0) >= 120),
    ).toBe(true);
    holds[1]!.resolve();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await second).toEqual({ data: { foo: 'bar' } });
  });

  it('keeps successful charges when pending finalization cannot rewrite the record', async () => {
    using cache = new InMemoryLRUCache();
    const fooKey = await rateLimitCacheKey('finalize-foo', 'Query.foo');
    const barKey = await rateLimitCacheKey('finalize-bar', 'Query.bar');
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          (key.startsWith(`${fooKey}:pending:`) || key.startsWith(`${barKey}:pending:`)) &&
          !key.endsWith(':finalized') &&
          (value as { finalized?: boolean } | undefined)?.finalized
        ) {
          throw new Error('finalize failed');
        }
        await cache.set(key, value, options);
      },
      delete: async (key: string) => {
        if (key.startsWith(`${fooKey}:pending:`) || key.startsWith(`${barKey}:pending:`)) {
          return false;
        }
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String, bar: String }',
      resolvers: { Query: { foo: () => 'foo', bar: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: 'finalize-foo',
              message: 'foo denied',
            },
            {
              type: 'Query',
              field: 'bar',
              max: 1,
              ttl: 60_000,
              identifier: 'finalize-bar',
              message: 'bar denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ foo bar }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'foo', bar: 'bar' } });
    for (const key of [fooKey, barKey]) {
      const pending = (await cache.getKeysByPrefix(`${key}:pending:`)).filter(
        pendingKey => !pendingKey.endsWith(':finalized'),
      );
      expect(pending).toHaveLength(1);
      expect(await cache.get(`${pending[0]}:finalized`)).toBe(true);
      const stored = (await cache.get(pending[0]!)) as { expiresAt: number; finalized?: boolean };
      expect(stored.finalized).toBeUndefined();
      await cache.set(pending[0]!, { ...stored, expiresAt: Date.now() - 1 }, { ttl: 60 });
    }
    const recovered = await execute({
      schema: s,
      document: parse('{ foo bar }'),
      contextValue: await contextFactory(),
    });
    expect(recovered.errors?.map(error => error.message)).toEqual(['foo denied', 'bar denied']);
    expect(await cache.get(`${fooKey}:refunds`)).toBeUndefined();
    expect(await cache.get(`${barKey}:refunds`)).toBeUndefined();
    expect(await effectiveBucket(cache, fooKey)).toHaveLength(2);
    expect(await effectiveBucket(cache, barKey)).toHaveLength(2);
  });

  it('reports a pending finalization failure without refunding a successful charge', async () => {
    using cache = new InMemoryLRUCache();
    const fooKey = await rateLimitCacheKey('finalize-report', 'Query.foo');
    const errors: unknown[] = [];
    const consoleError = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args[0]);
    });
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key.startsWith(`${fooKey}:pending:`) &&
          (key.endsWith(':finalized') || (value as { finalized?: boolean } | undefined)?.finalized)
        ) {
          throw new Error('finalize failed');
        }
        await cache.set(key, value, options);
      },
      delete: async (key: string) => {
        if (key.startsWith(`${fooKey}:pending:`)) {
          return false;
        }
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'foo' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: 'finalize-report',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    try {
      const result = await execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
      expect(result).toEqual({ data: { foo: 'foo' } });
      expect(errors).toContain('rate-limit pending finalization failed');
      expect(errors).toContain('rate-limit pending release failed');
      expect(await effectiveBucket(cache, fooKey)).toHaveLength(1);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('does not refund a successful charge after every finalization write failed', async () => {
    using cache = new InMemoryLRUCache();
    const windowMs = 120_000;
    const fooKey = await rateLimitCacheKey('finalize-all-failed', 'Query.foo', windowMs);
    const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    let writesBlocked = true;
    const wrapped = {
      get: async (key: string) => {
        const value = await cache.get(key);
        return value == null ? value : clone(value);
      },
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          writesBlocked &&
          key.startsWith(`${fooKey}:pending:`) &&
          (key.endsWith(':finalized') || (value as { finalized?: boolean } | undefined)?.finalized)
        ) {
          throw new Error('finalize failed');
        }
        await cache.set(key, clone(value), options);
      },
      delete: async (key: string) => {
        if (writesBlocked && key.startsWith(`${fooKey}:pending:`)) {
          return false;
        }
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'foo' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: windowMs,
              identifier: 'finalize-all-failed',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'foo' } });
    const pending = (await cache.getKeysByPrefix(`${fooKey}:pending:`)).filter(
      pendingKey => !pendingKey.endsWith(':finalized'),
    );
    expect(pending).toHaveLength(1);
    const stored = (await cache.get(pending[0]!)) as { expiresAt: number; finalized?: boolean };
    expect(stored.finalized).toBeUndefined();
    await cache.set(pending[0]!, { ...stored, expiresAt: Date.now() - 1 }, { ttl: 120 });
    writesBlocked = false;
    const recovered = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(recovered.errors?.[0]?.message).toBe('foo denied');
    expect(await cache.get(`${fooKey}:refunds`)).toBeUndefined();
  });

  it('does not let a second limiter refund a charge whose finalization writes failed', async () => {
    using cache = new InMemoryLRUCache();
    const windowMs = 120_000;
    const fooKey = await rateLimitCacheKey('finalize-peer', 'Query.foo', windowMs);
    const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    let writesBlocked = true;
    const wrapped = {
      get: async (key: string) => {
        const value = await cache.get(key);
        return value == null ? value : clone(value);
      },
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          writesBlocked &&
          key.startsWith(`${fooKey}:pending:`) &&
          (key.endsWith(':finalized') || (value as { finalized?: boolean } | undefined)?.finalized)
        ) {
          throw new Error('finalize failed');
        }
        await cache.set(key, clone(value), options);
      },
      delete: async (key: string) => {
        if (writesBlocked && key.startsWith(`${fooKey}:pending:`)) {
          return false;
        }
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'foo' } },
    });
    const plugin = () =>
      useMeshRateLimit({
        cache: wrapped as unknown as InMemoryLRUCache,
        config: [
          {
            type: 'Query',
            field: 'foo',
            max: 1,
            ttl: windowMs,
            identifier: 'finalize-peer',
            message: 'foo denied',
          },
        ],
      });
    const firstEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), plugin()],
    });
    const secondEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), plugin()],
    });
    const first = firstEnveloped({});
    const result = await first.execute({
      schema: first.schema,
      document: parse('{ foo }'),
      contextValue: await first.contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'foo' } });
    const pending = (await cache.getKeysByPrefix(`${fooKey}:pending:`)).filter(
      pendingKey => !pendingKey.endsWith(':finalized'),
    );
    expect(pending).toHaveLength(1);
    const stored = (await cache.get(pending[0]!)) as { expiresAt: number; finalized?: boolean };
    expect(stored.finalized).toBeUndefined();
    await cache.set(pending[0]!, { ...stored, expiresAt: Date.now() - 1 }, { ttl: 120 });
    writesBlocked = false;
    const second = secondEnveloped({});
    const recovered = await second.execute({
      schema: second.schema,
      document: parse('{ foo }'),
      contextValue: await second.contextFactory(),
    });
    expect(recovered.errors?.[0]?.message).toBe('foo denied');
    expect(await cache.get(`${fooKey}:refunds`)).toBeUndefined();
  });
});
