/* eslint-disable import/no-extraneous-dependencies */
import { setTimeout } from 'timers/promises';
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { createQuery, graphQLEnginePlugin } from './helpers.js';

/**
 * Hive Gateway rateLimiting parity (unit).
 *
 * Gateway sources:
 * - No dedicated rate-limit unit suite (identifyFn covered only via Mesh config API).
 * - Gateway `e2e/federation-rate-limiting`: identifier + TTL calmdown/pressure
 *   (programmatic config; Gateway suite stays as-is).
 *
 * Mesh also has `e2e/federation-rate-limiting` (Hive Gateway + Mesh plugin) for
 * programmatic config and `@rateLimit`. Redis twins live in consume-redis.spec.ts.
 */
describe('Rate Limit Plugin (Gateway config parity)', () => {
  // identifyFn is config-only (directive has no identifyFn argument).
  it('buckets with per-field identifyFn from resolved args', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({
      cache,
      mode: 'config',
      max: 1,
      ttl: 60_000,
      identifyFn: (_ctx, args) => String(args.id),
      message: 'Limited {args.id}',
    });
    expect(await execute({}, { id: 'a' })).toEqual({ data: { foo: 'bar' } });
    expect(await execute({}, { id: 'b' })).toEqual({ data: { foo: 'bar' } });
    const limitedA = await execute({}, { id: 'a' });
    expect(limitedA.errors?.[0]?.message).toBe('Limited a');
    expect(await execute({}, { id: 'b' })).toMatchObject({
      errors: [expect.objectContaining({ message: 'Limited b' })],
    });
  });

  it('prefers identifier over identifyFn when both are present at runtime', async () => {
    using cache = new InMemoryLRUCache();
    let identifyCalls = 0;
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo(id: ID): String }',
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
              identifier: 'fixed',
              // Runtime JS may pass both; typed union forbids this. Prefer identifier.
              identifyFn: () => {
                identifyCalls++;
                return 'from-fn';
              },
              message: 'hit',
            } as never,
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo(id: "x") }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { foo: 'bar' } });
    expect(await run()).toMatchObject({ errors: [expect.objectContaining({ message: 'hit' })] });
    expect(identifyCalls).toBe(0);
  });

  describe.each(['config', 'directive'] as const)('%s identityArgs / TTL ports', mode => {
    it('buckets with identityArgs without an identifier template', async () => {
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode,
        max: 1,
        ttl: 60_000,
        identityArgs: ['id'],
        message: 'Limited {$args.id}',
      });
      const context = { headers: { authorization: 'viewer-one' } };
      expect(await execute(context, { id: 'a' })).toEqual({ data: { foo: 'bar' } });
      expect(await execute(context, { id: 'b' })).toEqual({ data: { foo: 'bar' } });
      expect((await execute(context, { id: 'a' })).errors?.[0]?.message).toBe('Limited a');
      expect((await execute(context, { id: 'b' })).errors?.[0]?.message).toBe('Limited b');
    });

    // Ported from graphql-hive/gateway e2e/federation-rate-limiting (calmdown).
    it('should rate limit with calmdown', async () => {
      const rateLimitTtl = 200;
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode,
        field: 'foo',
        max: 5,
        ttl: rateLimitTtl,
        identifier: 'anonymous',
        message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
      });
      const query = '{ foo }';

      for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 5; j++) {
          await expect(execute({}, {}, query)).resolves.toEqual({
            data: { foo: 'bar' },
          });
        }
        await expect(execute({}, {}, query)).resolves.toEqual({
          errors: expect.arrayContaining([
            expect.objectContaining({
              message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
            }),
          ]),
        });
        await setTimeout(rateLimitTtl);
      }
    });

    // Ported from graphql-hive/gateway e2e/federation-rate-limiting (pressure).
    it('should rate limit under pressure', async () => {
      const rateLimitTtl = 200;
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode,
        field: 'foo',
        max: 5,
        ttl: rateLimitTtl,
        identifier: 'anonymous',
        message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
      });
      const query = '{ foo }';

      for (let i = 0; i < 5; i++) {
        if (i > 0) {
          await expect(execute({}, {}, query)).resolves.toEqual({
            errors: expect.arrayContaining([
              expect.objectContaining({
                message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
              }),
            ]),
          });
          await setTimeout(rateLimitTtl);
        }

        for (let j = 0; j < 5; j++) {
          await expect(execute({}, {}, query)).resolves.toEqual({
            data: { foo: 'bar' },
          });
        }

        await expect(execute({}, {}, query)).resolves.toEqual({
          errors: expect.arrayContaining([
            expect.objectContaining({
              message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
            }),
          ]),
        });

        const ttl = AbortSignal.timeout(rateLimitTtl);
        while (!ttl.aborted) {
          await execute({}, {}, query);
        }
      }
    });
  });
});
