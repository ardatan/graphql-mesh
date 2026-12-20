/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (lazy list items)', () => {
  it('closes a streamed producer when the pull fails', async () => {
    using cache = new InMemoryLRUCache();
    let returned = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            [Symbol.asyncIterator]() {
              return {
                next: async () => {
                  throw new Error('pull failed');
                },
                return: async () => {
                  returned = true;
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
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('pull failed');
    expect(returned).toBe(true);
  });

  it('reads a frozen streamed iterator result', async () => {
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
                      return Object.freeze({
                        done: false,
                        value: Promise.resolve({ __typename: 'User' }),
                      });
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
          },
        },
        User: { secret: () => 'secret-a' },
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
    expect(result).toEqual({ data: { nodes: [{ secret: 'secret-a' }] } });
  });

  it('lets a ready promised list item run before a slow sibling settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { nodes: [User!]! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          nodes: () => [slow.then(() => ({ id: 'slow' })), Promise.resolve({ id: 'ready' })],
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseSlow();
            }
            return parent.id;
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
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { nodes: [{ secret: 'slow' }, { secret: 'ready' }] } });
  });

  it('lets a ready inner list item run before a slow sibling settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { rows: [[User!]!]! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          rows: () => [[slow.then(() => ({ id: 'slow' })), Promise.resolve({ id: 'ready' })]],
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseSlow();
            }
            return parent.id;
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
      document: parse('{ rows { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { rows: [[{ secret: 'slow' }, { secret: 'ready' }]] } });
  });

  it('lets a ready streamed item run before a delayed first item settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { id: String, secret: String }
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
                      return {
                        done: false,
                        value: first.then(() => ({ __typename: 'User', id: 'slow' })),
                      };
                    }
                    if (step === 2) {
                      return { done: false, value: { __typename: 'User', id: 'ready' } };
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
          },
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseFirst();
            }
            return parent.id;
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
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { nodes: [{ secret: 'slow' }, { secret: 'ready' }] } });
  });

  it('lets a ready streamed row item run before a slow sibling settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { rows: [[User!]!]! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          rows: () => ({
            async *[Symbol.asyncIterator]() {
              yield [slow.then(() => ({ id: 'slow' })), Promise.resolve({ id: 'ready' })];
            },
          }),
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseSlow();
            }
            return parent.id;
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
      document: parse('{ rows { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { rows: [[{ secret: 'slow' }, { secret: 'ready' }]] } });
  });
});
