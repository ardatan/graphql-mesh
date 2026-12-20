/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (list occurrence and streams)', () => {
  it('reuses one abstract type decision for recording and completion', async () => {
    using cache = new InMemoryLRUCache();
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { user: Node! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: () => {
            calls += 1;
            return calls === 1 ? 'User' : 'Admin';
          },
        },
        Query: { user: () => ({ id: 'a' }) },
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
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'user-secret' } } });
    expect(calls).toBe(1);
  });

  it('resolveType can differ for the same object on two fields', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { primary: Node!, secondary: Node! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (_value: unknown, _context: unknown, info: { fieldName: string }) =>
            info.fieldName === 'secondary' ? 'Admin' : 'User',
        },
        Query: {
          primary: () => shared,
          secondary: () => shared,
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(
        '{ primary { ... on User { secret } } secondary { ... on Admin { secret } } }',
      ),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({
      data: {
        primary: { secret: 'user-secret' },
        secondary: { secret: 'admin-secret' },
      },
    });
  });

  it('a list item type error leaves successful siblings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => {
            if (!parent.__typename) {
              throw new Error('bad item');
            }
            return parent.__typename;
          },
        },
        Query: {
          nodes: () => [{}, { __typename: 'User' }],
        },
        User: { secret: () => 'secret-b' },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.path).toEqual(['nodes', 0]);
  });

  it('keeps separate type decisions for the same object under two list parents', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [Row!]! }
        type Row { node: Node }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (
            _value: unknown,
            _context: unknown,
            info: { path: { key: string | number; prev?: unknown } },
          ) => {
            let current: { key: string | number; prev?: unknown } | undefined = info.path;
            let index: number | undefined;
            while (current) {
              if (typeof current.key === 'number') {
                index = current.key;
              }
              current = current.prev as typeof current;
            }
            return index === 1 ? 'Admin' : 'User';
          },
        },
        Query: { rows: () => [{ node: shared }, { node: shared }] },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ rows { node { ... on User { secret } ... on Admin { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({
      data: {
        rows: [{ node: { secret: 'user-secret' } }, { node: { secret: 'admin-secret' } }],
      },
    });
  });

  it('replays the first synchronous type error instead of resolving again', async () => {
    using cache = new InMemoryLRUCache();
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => {
            if (!parent.__typename) {
              calls += 1;
              if (calls === 1) {
                throw new Error('first type failure');
              }
              return 'User';
            }
            return parent.__typename;
          },
        },
        Query: { nodes: () => [{}, { __typename: 'User' }] },
        User: { secret: () => 'secret-b' },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.message).toBe('first type failure');
    expect(calls).toBe(1);
  });

  it('a rejected list item promise leaves successful siblings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => [
            Promise.reject(new Error('bad item')),
            Promise.resolve({ __typename: 'User' }),
          ],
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
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.path).toEqual(['nodes', 0]);
  });

  it('resolves the same object separately for each list occurrence', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: () => {
            calls += 1;
            return calls === 1 ? 'User' : 'Admin';
          },
        },
        Query: { nodes: () => [shared, shared] },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
  });

  it('keeps list occurrence types when promised items finish out of order', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: () => {
            calls += 1;
            return calls === 1 ? 'User' : 'Admin';
          },
        },
        Query: {
          nodes: () => [slow.then(() => shared), Promise.resolve(shared)],
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const pending = execute({
      schema: s,
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
    });
    releaseSlow();
    const result = await pending;
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
  });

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

  it('treats a sparse list hole as a missing item', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            const items: Array<{ __typename: string } | undefined> = [];
            items[1] = { __typename: 'User' };
            return items;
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
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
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

  it('passes the original source to field resolvers and isTypeOf', async () => {
    using cache = new InMemoryLRUCache();
    class Account {
      #secret = 'secret-a';
      get secret() {
        return this.#secret;
      }
    }
    const account = new Account();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Query: { node: () => account },
        User: {
          secret: parent => parent.secret,
        },
      },
    });
    (schema.getType('User') as { isTypeOf?: (value: unknown) => boolean }).isTypeOf = value =>
      value === account;
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { node: { secret: 'secret-a' } } });
  });

  it('keeps fallback typeResolver decisions separate for each list occurrence', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Query: { nodes: () => [shared, shared] },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
      typeResolver: () => {
        calls += 1;
        return calls === 1 ? 'User' : 'Admin';
      },
    });
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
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
});
