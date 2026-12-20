/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (streamed lists)', () => {
  it('does not drain a streamed composite list before the executor pulls it', async () => {
    using cache = new InMemoryLRUCache();
    let pulls = 0;
    const pullsWhenSecretRan: number[] = [];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            initialCount: 1,
            async *[Symbol.asyncIterator]() {
              pulls += 1;
              yield { __typename: 'User', id: 'a' };
              pulls += 1;
              yield { __typename: 'User', id: 'b' };
            },
          }),
        },
        User: {
          secret: () => {
            pullsWhenSecretRan.push(pulls);
            return 'secret-a';
          },
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({
      nodes: [{ secret: 'secret-a' }, { secret: 'secret-a' }],
    });
    expect(pullsWhenSecretRan[0]).toBe(1);
    expect(pulls).toBe(2);
  });

  it('handles a nested rejected item before a delayed sibling finishes', async () => {
    using cache = new InMemoryLRUCache();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    let releaseSibling!: () => void;
    const siblingGate = new Promise<void>(resolve => {
      releaseSibling = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [[Node]] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          rows: () => [
            [Promise.reject(new Error('bad item'))],
            siblingGate.then(() => [{ __typename: 'User' }]),
          ],
        },
        User: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    try {
      const pending = execute({
        schema: s,
        document: parse('{ rows { secret } }'),
        contextValue: await contextFactory(),
      });
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
      releaseSibling();
      const result = await pending;
      expect(result.errors?.[0]?.message).toBe('bad item');
      expect(result.data).toEqual({ rows: [[null], [{ secret: 'secret-b' }]] });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('keeps a rejected streamed item from hiding the next item', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            let step = 0;
            return {
              [Symbol.asyncIterator]() {
                return {
                  next: async () => {
                    step += 1;
                    if (step === 1) {
                      return { done: false, value: Promise.reject(new Error('bad item')) };
                    }
                    if (step === 2) {
                      return { done: false, value: { __typename: 'User' } };
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
          },
        },
        User: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('bad item');
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
  });

  it('forwards abort to a pending non-generator pull', async () => {
    using cache = new InMemoryLRUCache();
    let returned = false;
    let releasePull!: () => void;
    const pull = new Promise<void>(resolve => {
      releasePull = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  pull.then(() => ({
                    done: false,
                    value: { __typename: 'User' },
                  })),
                return: async () => {
                  returned = true;
                  releasePull();
                  return { done: true, value: undefined };
                },
              };
            },
          }),
        },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const abort = new AbortController();
    // The executor reads `signal`. Envelop types this call as ExecutionArgs,
    // which does not declare that field.
    const execArgs: Parameters<typeof execute>[0] & { signal: AbortSignal } = {
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
      signal: abort.signal,
    };
    const pending = execute(execArgs);
    await new Promise(resolve => setTimeout(resolve, 20));
    abort.abort();
    await pending.catch(() => undefined);
    expect(returned).toBe(true);
  });

  it('records runtime types for an inner async list', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [[Node]] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          rows: () => [
            {
              async *[Symbol.asyncIterator]() {
                yield { __typename: 'User' };
              },
            },
          ],
        },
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
              identifier: 'node-bucket',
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
    const result = await execute({
      schema: s,
      document: parse('{ rows { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });
});
