/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (context isolation)', () => {
  it('nested context-only rule charges once even when a later rule uses $this', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { users: [User!]! }
        type User {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "context limited")
            @rateLimit(max: 1, window: "1m", when: "$this.isVip", identifier: "{$this.id}")
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            { id: 'a', isVip: false },
            { id: 'b', isVip: false },
          ],
        },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ users { secret } }'),
        contextValue: await contextFactory(),
      });
    };

    expect(await run()).toEqual({
      data: { users: [{ secret: 'secret-a' }, { secret: 'secret-b' }] },
    });
    expect(secret).toHaveBeenCalledTimes(2);

    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('context limited');
    expect(secret).toHaveBeenCalledTimes(2);
  });

  it('overlapping executes that reuse one context keep separate admissions', async () => {
    using cache = new InMemoryLRUCache();
    let releaseUsers!: () => void;
    const usersGate = new Promise<void>(resolve => {
      releaseUsers = resolve;
    });
    let enteredUsers = 0;
    let releaseEnteredUsers!: () => void;
    const bothUsersEntered = new Promise<void>(resolve => {
      releaseEnteredUsers = resolve;
    });
    const secret = jest.fn(() => 'secret');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { users: [Node!]! }
        type User implements Node {
          id: ID!
          secret: String
        }
        type Bot implements Node {
          id: ID!
          secret: String
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          users: async () => {
            enteredUsers += 1;
            if (enteredUsers === 2) {
              releaseEnteredUsers();
            }
            await bothUsersEntered;
            await usersGate;
            return [{ __typename: 'User', id: 'a' }];
          },
        },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const shared = { userId: 'u1' };
    const { schema: s, execute } = getEnveloped(shared);
    const run = () =>
      execute({
        schema: s,
        document: parse('{ users { ... on User { secret } } }'),
        contextValue: shared,
      });

    const first = run();
    const second = run();
    await bothUsersEntered;
    releaseUsers();
    const results = await Promise.all([first, second]);
    const ok = results.filter(result => result.errors == null);
    const limited = results.filter(result =>
      result.errors?.some(error => error.message === 'limited'),
    );
    expect(ok).toHaveLength(1);
    expect(limited).toHaveLength(1);
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('overlapping executes that share one context do not share rate-limit state', async () => {
    using cache = new InMemoryLRUCache();
    const seen: unknown[] = [];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
        User: {
          secret: (_parent, _args, context: { userId: string }) => {
            seen.push(context.userId);
            return context.userId;
          },
        },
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
              identifier: '{$context.userId}',
              message: 'node denied',
            },
          ],
        }),
      ],
    });
    const shared = { userId: 'shared-user' };
    const { schema: s, execute } = getEnveloped(shared);
    const run = () =>
      execute({
        schema: s,
        document: parse('{ node { secret } }'),
        contextValue: shared,
      });
    const results = await Promise.all([run(), run()]);
    expect(seen).toEqual(['shared-user']);
    expect(results.filter(result => result.data?.node?.secret === 'shared-user')).toHaveLength(1);
    expect(results.filter(result => result.errors?.[0]?.message === 'node denied')).toHaveLength(1);
  });

  it('reads private context fields through the execution state binding', async () => {
    using cache = new InMemoryLRUCache();
    class Context {
      #id = 'u1';

      get userId() {
        return this.#id;
      }

      read() {
        return this.#id;
      }
    }
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { who: String }',
      resolvers: {
        Query: {
          who: (_parent, _args, context: Context) => `${context.userId}:${context.read()}`,
        },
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
              type: 'Query',
              field: 'who',
              max: 1,
              ttl: 60_000,
              identifier: '{$context.userId}',
              message: 'who denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute } = getEnveloped(new Context());
    const result = await execute({
      schema: s,
      document: parse('{ who }'),
      contextValue: new Context(),
    });
    expect(result).toEqual({ data: { who: 'u1:u1' } });
  });
});
