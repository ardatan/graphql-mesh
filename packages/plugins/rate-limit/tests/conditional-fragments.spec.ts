/* eslint-disable import/no-extraneous-dependencies */
import { parse, validate } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (fragment ceilings)', () => {
  it('does not charge a type-conditioned fragment before the runtime type is known', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Pet {
          name: String!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { pet: Pet! }
        type Dog implements Pet {
          name: String!
          secret: String
        }
        type Cat implements Pet {
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Cat' },
        Query: { pet: () => ({ __typename: 'Cat', name: 'c', secret: 's' }) },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ pet { ... on Dog { secret } name } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { pet: { name: 'c' } } });
    expect(await run()).toEqual({ data: { pet: { name: 'c' } } });
  });

  it('narrower interface fragments still consume that interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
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
              type: 'Named',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { ... on Named { secret } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('named limited');
  });

  it('later exclusive interface fragments do not hide the executed interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { root: Root! }
        type A { item: Node }
        type B { item: Other }
        type User implements Node & Other { secret: String }
      `,
      resolvers: {
        Root: { __resolveType: () => 'A' },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: { root: () => ({ __typename: 'A', item: { __typename: 'User' } }) },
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
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'node limited',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ root { ... on A { item { secret } } ... on B { item { secret } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { root: { item: { secret: 'secret-a' } } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('node limited');
  });

  it('does not coerce arguments on an inactive type-conditioned fragment', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Pet { name: String! }
        type Query { pet: Pet! }
        type Dog implements Pet { name: String!, secret(id: ID! = "x"): String }
        type Cat implements Pet { name: String! }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Cat' },
        Query: { pet: () => ({ __typename: 'Cat', name: 'c' }) },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [{ type: 'Dog', field: 'secret', max: 1, ttl: 60_000, identifier: 'x' }],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('query($id: ID) { pet { name ... on Dog { secret(id: $id) } } }'),
      variableValues: { id: null },
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { pet: { name: 'c' } } });
  });

  it('reused execute args charge a deferred type-conditioned field again', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Pet { name: String! }
        type Query { pet: Pet! }
        type Dog implements Pet { name: String!, secret: String }
        type Cat implements Pet { name: String! }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Dog' },
        Query: { pet: () => ({ __typename: 'Dog', name: 'd' }) },
        Dog: { secret: () => 'secret-d' },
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
              type: 'Dog',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'dog limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const args = {
      schema: s,
      document: parse('{ pet { ... on Dog { secret } } }'),
      contextValue: await contextFactory(),
    };
    expect(await execute(args)).toEqual({ data: { pet: { secret: 'secret-d' } } });
    const limited = await execute(args);
    expect(limited.errors?.[0]?.message).toBe('dog limited');
  });

  it('inactive nested interface fragments do not apply that interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { secret: String }
        type Cat implements Node & Named { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User' }) },
        User: { secret: () => 'secret-a' },
        Cat: { secret: () => 'secret-c' },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const inactive = await execute({
      schema: s,
      document: parse('{ user { secret ... on Cat { ... on Named { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(inactive).toEqual({ data: { user: { secret: 'secret-a' } } });
    const active = await execute({
      schema: s,
      document: parse('{ user { ... on Named { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(active.errors?.[0]?.message).toBe('named denied');
  });

  it('list items keep the interface quota of the branch that produced each item', async () => {
    using cache = new InMemoryLRUCache();
    let releaseB: (() => void) | undefined;
    const aRecorded = new Promise<void>(resolve => {
      releaseB = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { items: [Root!]! }
        type A { item: Node }
        type B { item: Other }
        type User implements Node & Other { id: ID!, secret: String }
      `,
      resolvers: {
        Root: {
          __resolveType: (parent: { __typename: string }) => parent.__typename,
        },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: {
          items: () => [{ __typename: 'A' }, { __typename: 'B' }],
        },
        A: {
          item: async () => {
            releaseB?.();
            return { __typename: 'User', id: 'a' };
          },
        },
        B: {
          item: async () => {
            await aRecorded;
            return { __typename: 'User', id: 'b' };
          },
        },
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
              type: 'Node',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ items { ... on A { item { secret } } ... on B { item { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({
      items: [{ item: { secret: null } }, { item: { secret: 'secret' } }],
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('composite fields under an active Named fragment still consume that quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID! }
        interface Named { profile: Profile }
        type Profile { label: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, profile: Profile }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
        User: { profile: () => ({ label: 'a' }) },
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
              type: 'Named',
              field: 'profile',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named limited',
            },
            {
              type: 'User',
              field: 'profile',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { ... on Named { profile { label } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { profile: { label: 'a' } } } });
    expect((await run()).errors?.[0]?.message).toBe('named limited');
  });

  it('a parent Named fragment does not apply Named quota to a child field', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { child: Node }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { child: Node, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User' }) },
        User: {
          child: () => ({ __typename: 'User' }),
          secret: () => 'secret-a',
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { ... on Named { child { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { child: { secret: 'secret-a' } } } });
  });

  it('an inactive named fragment occurrence does not apply its interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { secret: String }
        type Cat implements Node & Named { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User' }) },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse(`
        query {
          user {
            ... on Cat { ...Secret }
            ...Fields
          }
        }
        fragment Fields on Node { secret }
        fragment Secret on Named { secret }
      `),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'secret-a' } } });
  });

  it('interface list results keep the executed interface for each element', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { items: [Root!]! }
        type A { entries: [Node!] }
        type B { entries: [Other!] }
        type User implements Node & Other { id: ID!, secret: String }
      `,
      resolvers: {
        Root: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: { items: () => [{ __typename: 'A' }, { __typename: 'B' }] },
        A: { entries: () => [{ __typename: 'User', id: 'a' }] },
        B: { entries: () => [{ __typename: 'User', id: 'b' }] },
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
              type: 'Node',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(
        '{ items { ... on A { entries { secret } } ... on B { entries { secret } } } }',
      ),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({
      items: [{ entries: [{ secret: null }] }, { entries: [{ secret: 'secret' }] }],
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('nested list elements keep their own runtime type for interface ceilings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { grid: [[Node!]!]! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { grid: () => [[{ __typename: 'User', id: 'a' }]] },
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
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ grid { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ grid: [[{ secret: null }]] });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('merged parent selections keep an earlier interface fragment ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, secret: String }
        type Cat implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { ... on Named { secret } } user { id } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ user: { secret: null, id: 'a' } });
    expect(result.errors?.[0]?.message).toBe('named denied');
  });

  it('does not treat the first union member as a guaranteed fragment match', async () => {
    using cache = new InMemoryLRUCache();
    const child = jest.fn((parent: { __typename: string }) =>
      parent.__typename === 'A' ? { __typename: 'X', id: 'x' } : { __typename: 'Y', id: 'y' },
    );
    const schema = makeExecutableSchema({
      typeDefs: `
        union Root = A | B
        interface Node { child: Child }
        interface Child { id: ID!, secret: String }
        type Query { root: Root! }
        type A implements Node { child: X }
        type B implements Node { child: Y }
        type X implements Child { id: ID!, secret: String }
        type Y implements Child { id: ID!, secret: String }
      `,
      resolvers: {
        Root: { __resolveType: () => 'B' },
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Child: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: { root: () => ({ __typename: 'B' }) },
        A: { child },
        B: { child },
        Y: { secret: () => 'secret-y' },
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
              type: 'X',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'x denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ root { ... on Node { child { ... on X { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { root: { child: {} } } });
    expect(child).toHaveBeenCalled();
  });

  it('an iterable list still applies a Named fragment ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node & Named { secret: String }
        type Plain implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Named: { __resolveType: () => 'User' },
        Query: {
          nodes: function* () {
            yield { __typename: 'User' };
          },
        },
        User: { secret: () => 'secret' },
        Plain: { secret: () => 'plain' },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { ... on Named { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('named denied');
    expect(result.data).toEqual({ nodes: [{ secret: null }] });
  });

  it('an undeclared field does not inherit the parent type during preflight', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Base { secret: String }
        interface HasChild { child: Child }
        union Child = A | B
        type Query { node: Base! }
        type A implements Base & HasChild { secret: String, child: Child }
        type B { child: Child }
      `,
      resolvers: {
        Base: { __resolveType: () => 'A' },
        HasChild: { __resolveType: () => 'A' },
        Child: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: { node: () => ({ __typename: 'A' }) },
        A: {
          secret,
          child: () => ({ __typename: 'B' }),
        },
        B: { child: () => ({ __typename: 'B' }) },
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
              type: 'Base',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'base denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ node { ... on HasChild { child { ... on Base { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result.errors?.some(error => error.message === 'base denied')).toBeFalsy();
    expect(result).toEqual({ data: { node: { child: {} } } });
    expect(secret).not.toHaveBeenCalled();
  });

  it('stops early when every HasChild child matches Base', async () => {
    using cache = new InMemoryLRUCache();
    const node = jest.fn(() => ({ __typename: 'A' }));
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Base { secret: String }
        interface HasChild { child: Base }
        type Query { node: Base! }
        type A implements Base & HasChild { secret: String, child: Base }
      `,
      resolvers: {
        Base: { __resolveType: () => 'A' },
        HasChild: { __resolveType: () => 'A' },
        Query: { node },
        A: {
          secret,
          child: () => ({ __typename: 'A' }),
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
              type: 'Base',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'base denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ node { ... on HasChild { child { ... on Base { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('base denied');
    expect(result.data).toBeUndefined();
    expect(node).not.toHaveBeenCalled();
    expect(secret).not.toHaveBeenCalled();
  });

  it('ignores an inactive interface candidate after a concrete producer', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { iface: Node, concrete: User }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          iface: () => ({ __typename: 'User' }),
          concrete: () => ({ __typename: 'User' }),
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
    const result = await execute({
      schema: s,
      document: parse(`{
        node: iface @skip(if: true) { secret }
        node: concrete { secret }
      }`),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { node: { secret: 'secret-a' } } });
  });
});
