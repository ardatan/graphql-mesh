/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (shared admissions)', () => {
  it('aliased interface fields charge distinct context-only locations', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { user: Node! }
        type User implements Node {
          id: ID!
          secret: String
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          user: () => ({ __typename: 'User', id: 'a' }),
        },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { first: secret second: secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.map(error => error.message)).toEqual(['limited']);
    expect(result.errors?.[0]?.path).toEqual(['user', 'second']);
    // Exhausted static interface quota stops the operation before parent work.
    expect(result.data).toBeUndefined();
    expect(secret).toHaveBeenCalledTimes(0);
  });

  it('keeps context-only share when a later plugin replaces the executor', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { user: User! }
        type User {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
      `,
      resolvers: {
        Query: { user: () => ({ id: 'a' }) },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({ cache, config: [] }),
        // Mimic useJIT: replace execute without composing any prior wrapper.
        {
          onExecute({ setExecuteFn }) {
            setExecuteFn(args => normalizedExecutor(args));
          },
        },
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'secret' } } });
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a context-only admission across different maxima', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node {
          id: ID!
          secret(tier: String!): String
        }
        type Query { nodes: [Node!]! node(tier: String!): Node! }
        type User implements Node {
          id: ID!
          secret(tier: String!): String
        }
        type Admin implements Node {
          id: ID!
          secret(tier: String!): String
        }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => parent.__typename ?? 'User',
        },
        Query: {
          nodes: () => [
            { __typename: 'User', id: 'u' },
            { __typename: 'Admin', id: 'a' },
          ],
          node: () => ({ __typename: 'Admin', id: 'a' }),
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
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
              max: 10,
              ttl: 60_000,
              identifier: '{context.userId}',
              maxFn: (_ctx, args) => ((args as { tier?: string }).tier === 'gold' ? 10 : 1),
            },
          ],
        }),
      ],
    });
    const run = async (document: string) => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse(document),
        contextValue: await contextFactory(),
      });
    };
    const mixed = await run(
      '{ nodes { ... on User { secret(tier: "gold") } ... on Admin { secret(tier: "free") } } }',
    );
    expect(mixed.data).toEqual({
      nodes: [{ secret: 'user-secret' }, { secret: null }],
    });
    expect(mixed.errors?.[0]?.message).toMatch(/exceeded/);
    const laterFree = await run('{ node(tier: "free") { secret(tier: "free") } }');
    expect(laterFree.errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('overlapping executes that reuse one args object keep the first admission', async () => {
    using cache = new InMemoryLRUCache();
    let releaseUser!: () => void;
    const userGate = new Promise<void>(resolve => {
      releaseUser = resolve;
    });
    let releaseEntered!: () => void;
    const firstEntered = new Promise<void>(resolve => {
      releaseEntered = resolve;
    });
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          user: async () => {
            releaseEntered();
            await userGate;
            return { secret: 'pending' };
          },
        },
        User: { secret },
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
              identifier: '{context.userId}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const args = {
      schema: s,
      document: parse('{ user { secret } }'),
      contextValue: await contextFactory(),
    };
    const first = execute(args);
    await firstEntered;
    const second = execute(args);
    const secondResult = await second;
    releaseUser();
    const firstResult = await first;
    expect(secondResult.errors?.[0]?.message).toBe('user limited');
    expect(firstResult).toEqual({ data: { user: { secret: 'secret-a' } } });
    expect(secret).toHaveBeenCalledTimes(1);
  });
});
