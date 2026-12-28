import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { GraphQLSchema, parse, print } from 'graphql';
import { createYoga } from 'graphql-yoga';
import _ from 'lodash';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import { asArray, mergeDeep } from '@graphql-tools/utils';
import type { ExecutionResult } from '@graphql-tools/utils';
import { useDeferStream } from '@graphql-yoga/plugin-defer-stream';
import { AsyncDisposableStack } from '@whatwg-node/disposablestack';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';
import { assertAsyncIterable, composeLocalSchemasWithApollo, createPartGateway } from './helpers';

function mergeIncrementalResults(values: ExecutionResult[]) {
  const result: ExecutionResult = {};
  for (const value of values) {
    if (value.data) {
      if (!result.data) {
        result.data = value.data;
      } else {
        result.data = mergeDeep([result.data, value.data]);
      }
    }
    if (value.errors) {
      result.errors = result.errors || [];
      result.errors = [...result.errors, ...value.errors];
    }
    if (value.incremental) {
      for (const incremental of value.incremental) {
        if (incremental.path) {
          result.data = result.data || {};
          const incrementalItems = incremental.items
            ? asArray(incremental.items).filter(item => item != null)
            : [];
          if (incremental.data != null) {
            incrementalItems.unshift(incremental.data);
          }
          for (const incrementalItem of incrementalItems) {
            if (!incremental.path.length) {
              result.data = mergeDeep([result.data, incrementalItem]);
            } else {
              const existingData = _.get(result.data, incremental.path);
              if (!existingData) {
                _.set(result.data, incremental.path, incrementalItem);
              } else {
                _.set(result.data, incremental.path, mergeDeep([existingData, incrementalItem]));
              }
            }
          }
        }
        if (incremental.errors) {
          result.errors = result.errors || [];
          result.errors = [...result.errors, ...incremental.errors];
        }
      }
    }
  }
  return result;
}

describe('Defer/Stream', () => {
  const users = [
    { id: '1', name: 'Ada Lovelace' },
    { id: '2', name: 'Alan Turing' },
  ];
  const posts = [
    { id: '1', title: 'Hello, World!', authorId: '1' },
    { id: '2', title: 'My Story', authorId: '2' },
  ];
  function resolveWithDelay<T>(value: () => T, delay: number): Promise<T> {
    return setTimeout(delay).then(() => value());
  }
  const usersSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          user(id: ID!): User
          users: [User]
          usersStream: [User]
        }

        type User @key(fields: "id") {
          id: ID!
          name: String!
        }
      `),
      resolvers: {
        User: {
          __resolveReference: (user: { id: string }) =>
            resolveWithDelay(() => users.find(u => u.id === user.id), 500),
        },
        Query: {
          users: () => resolveWithDelay(() => users, 300),
          user: (_, { id }) => resolveWithDelay(() => users.find(user => user.id === id), 500),
          usersStream: async function* usersStream() {
            for (const user of users) {
              yield user;
              await setTimeout(500);
            }
          },
        },
      },
    },
  ]);
  const usersServer = createYoga({
    logging: false,
    schema: usersSubgraph,
    plugins: [useDeferStream()],
  });
  const postsSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          post(id: ID!): Post
          posts: [Post]
        }

        type Post @key(fields: "id") {
          id: ID!
          title: String
          author: User!
        }

        extend type User @key(fields: "id") {
          id: ID! @external
          posts: [Post]
        }
      `),
      resolvers: {
        Post: {
          __resolveReference: (post: { id: string }) =>
            resolveWithDelay(() => posts.find(p => p.id === post.id), 300),
          author: (post: { authorId: string }) =>
            resolveWithDelay(() => users.find(user => user.id === post.authorId), 300),
        },
        User: {
          __resolveReference: (user: { id: string }) =>
            resolveWithDelay(() => users.find(u => u.id === user.id), 300),
          posts: (user: { id: string }) =>
            resolveWithDelay(() => posts.filter(post => post.authorId === user.id), 300),
        },
        Query: {
          post: (_, { id }) => resolveWithDelay(() => posts.find(post => post.id === id), 300),
          posts: () => resolveWithDelay(() => posts, 300),
          postsStream: async function* postsStream() {
            for (const post of posts) {
              yield post;
              await setTimeout(500);
            }
          },
        },
      },
    },
  ]);
  const postsServer = createYoga({
    logging: false,
    schema: postsSubgraph,
    plugins: [useDeferStream()],
  });
  const disposableStack = new AsyncDisposableStack();
  let schema: GraphQLSchema;
  let finalResult: ExecutionResult;
  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'users', schema: usersSubgraph },
      { name: 'posts', schema: postsSubgraph },
    ]);
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const subgraphName = subschemaConfig.name.toLowerCase();
        if (subgraphName === 'users') {
          const origExecutor = disposableStack.use(
            buildHTTPExecutor({
              endpoint: 'http://localhost:4001/graphql',
              fetch: usersServer.fetch,
            }),
          );
          subschemaConfig.executor = async function usersExecutor(execReq) {
            const result = await origExecutor(execReq);
            if (process.env['DEBUG']) {
              console.log({
                subgraphName,
                document: print(execReq.document),
                result: inspect(result, false, Infinity),
              });
            }
            return result;
          };
        } else if (subgraphName === 'posts') {
          const origExecutor = disposableStack.use(
            buildHTTPExecutor({
              endpoint: 'http://localhost:4002/graphql',
              fetch: postsServer.fetch,
            }),
          );
          subschemaConfig.executor = async function postsExecutor(execReq) {
            const result = await origExecutor(execReq);
            if (process.env['DEBUG']) {
              console.log({
                subgraphName,
                document: print(execReq.document),
                result: inspect(result, false, Infinity),
              });
            }
            return result;
          };
        } else {
          throw new Error(`Unknown subgraph: ${subgraphName}`);
        }
      },
    });
    finalResult = (await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          users {
            id
            name
            posts {
              id
              title
              author {
                id
                name
              }
            }
          }
          posts {
            id
            title
            author {
              id
              name
              posts {
                id
                title
              }
            }
          }
        }
      `),
    })) as ExecutionResult;
  });
  it('defers the root fields', async () => {
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          ... @defer {
            users {
              id
              name
              posts {
                id
                title
                author {
                  id
                  name
                }
              }
            }
          }
          ... @defer {
            posts {
              id
              title
              author {
                id
                name
                posts {
                  id
                  title
                }
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${value.errors}`);
      }
      values.push(value);
    }
    expect(values).toMatchSnapshot('defer-root-fields');
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult).toEqual(finalResult);
  });
  it('defers the nested fields', async () => {
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          users {
            id
            name
            ... @defer {
              posts {
                id
                ... @defer {
                  title
                }
                author {
                  id
                  ... @defer {
                    name
                  }
                }
              }
            }
          }
          ... @defer {
            posts {
              id
              title
              author {
                id
                ... @defer {
                  name
                }
                posts {
                  id
                  title
                }
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${value.errors}`);
      }
      values.push(value);
    }
    expect(values).toMatchSnapshot('defer-nested-fields');
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult).toEqual(finalResult);
  });
  it('streams', async () => {
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          usersStream @stream {
            id
            name
            posts {
              id
              title
              author {
                id
                name
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${value.errors}`);
      }
      values.push(value);
    }
    expect(values).toMatchSnapshot('stream');
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult).toEqual({
      data: {
        usersStream: [
          {
            id: '1',
            name: 'Ada Lovelace',
            posts: [
              {
                id: '1',
                title: 'Hello, World!',
                author: {
                  id: '1',
                  name: 'Ada Lovelace',
                },
              },
            ],
          },
          {
            id: '2',
            name: 'Alan Turing',
            posts: [
              {
                id: '2',
                title: 'My Story',
                author: {
                  id: '2',
                  name: 'Alan Turing',
                },
              },
            ],
          },
        ],
      },
    });
  });

  afterAll(() => disposableStack.disposeAsync());
});

describe('Defer/Stream - entity-level defer on merged types', () => {
  const slowSubgraphDelayMs = 1000;
  const menuItems = [
    { id: '1', name: 'Item 1', prepSequenceMultiLocationId: 'p1' },
    { id: '2', name: 'Item 2', prepSequenceMultiLocationId: 'p2' },
  ];
  const menusSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          menuItems: [MenuItem]
        }

        type MenuItem @key(fields: "id") {
          id: ID!
          name: String!
          prepSequenceMultiLocationId: ID
        }
      `),
      resolvers: {
        Query: {
          menuItems: () => menuItems,
        },
        MenuItem: {
          __resolveReference: (ref: { id: string }) => menuItems.find(item => item.id === ref.id),
        },
      },
    },
  ]);
  const kitchenSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type PrepSequence {
          id: ID!
        }

        type MenuItem @key(fields: "id") {
          id: ID!
          prepSequenceMultiLocationId: ID @external
          prepSequence: PrepSequence @requires(fields: "prepSequenceMultiLocationId")
        }
      `),
      resolvers: {
        MenuItem: {
          __resolveReference: (ref: { id: string }) => ref,
          prepSequence: async (ref: { prepSequenceMultiLocationId: string }) => {
            await setTimeout(slowSubgraphDelayMs);
            return { id: `seq-${ref.prepSequenceMultiLocationId}` };
          },
        },
      },
    },
  ]);
  const menusServer = createYoga({
    logging: false,
    schema: menusSubgraph,
    plugins: [useDeferStream()],
  });
  const kitchenServer = createYoga({
    logging: false,
    schema: kitchenSubgraph,
    plugins: [useDeferStream()],
  });
  const disposableStack = new AsyncDisposableStack();
  let schema: GraphQLSchema;
  let supergraphSdl: string;
  beforeAll(async () => {
    supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'menus', schema: menusSubgraph },
      { name: 'kitchen', schema: kitchenSubgraph },
    ]);
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const server =
          subschemaConfig.name.toLowerCase() === 'kitchen' ? kitchenServer : menusServer;
        subschemaConfig.executor = disposableStack.use(
          buildHTTPExecutor({
            endpoint: 'http://localhost:4003/graphql',
            fetch: server.fetch,
          }),
        );
      },
    });
  });
  afterAll(() => disposableStack.disposeAsync());
  it('flushes the initial payload before deferred merged fields resolve', async () => {
    const start = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          menuItems {
            ... on MenuItem {
              id
              name
            }
            ... on MenuItem @defer {
              prepSequence {
                id
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    let initialPayload: ExecutionResult | undefined;
    for await (const value of result) {
      if (!initialPayload) {
        initialPayload = value;
        // the initial payload must not wait for the deferred merged fields
        expect(Date.now() - start).toBeLessThan(slowSubgraphDelayMs);
      }
      values.push(value);
    }
    expect(initialPayload).toEqual({
      data: {
        menuItems: [
          { id: '1', name: 'Item 1' },
          { id: '2', name: 'Item 2' },
        ],
      },
      hasNext: true,
    });
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult).toEqual({
      data: {
        menuItems: [
          { id: '1', name: 'Item 1', prepSequence: { id: 'seq-p1' } },
          { id: '2', name: 'Item 2', prepSequence: { id: 'seq-p2' } },
        ],
      },
    });
  });

  it.each([
    [
      'fields of the root subgraph',
      '{ menuItems { ... @defer { name } } }',
      [{ name: 'Item 1' }, { name: 'Item 2' }],
    ],
    [
      'a field with @requires',
      '{ menuItems { ... @defer { prepSequence { id } } } }',
      [{ prepSequence: { id: 'seq-p1' } }, { prepSequence: { id: 'seq-p2' } }],
    ],
    [
      'fields of both subgraphs in a named fragment',
      '{ menuItems { ...F @defer } } fragment F on MenuItem { name prepSequence { id } }',
      [
        { name: 'Item 1', prepSequence: { id: 'seq-p1' } },
        { name: 'Item 2', prepSequence: { id: 'seq-p2' } },
      ],
    ],
  ])('resolves a selection that only defers %s', async (_name, query, menuItems) => {
    const result = await normalizedExecutor({ schema, document: parse(query) });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    expect(values[0]).toEqual({ data: { menuItems: [{}, {}] }, hasNext: true });
    expect(mergeIncrementalResults(values)).toEqual({ data: { menuItems } });
  });

  it('resolves a deferred field of another subgraph when the key is not selected', async () => {
    const result = await normalizedExecutor({
      schema,
      document: parse('{ menuItems { name ... @defer { prepSequence { id } } } }'),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        menuItems: [
          { name: 'Item 1', prepSequence: { id: 'seq-p1' } },
          { name: 'Item 2', prepSequence: { id: 'seq-p2' } },
        ],
      },
    });
  });

  it.each([
    ['{ menuItems { id ... @defer { name } } }', 2],
    ['{ menuItems { id ... @defer { prepSequence { id } } } }', 2],
    ['{ menuItems { id ... @defer { prepSequence { id } name } } }', 3],
    ['{ menuItems { id ... @defer { name ... @defer { prepSequence { id } } } } }', 3],
  ])('requests each field of %s once', async (query, count) => {
    const requests: string[] = [];
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const execute = executorFromSchema(
          subschemaConfig.name.toLowerCase() === 'kitchen' ? kitchenSubgraph : menusSubgraph,
        );
        subschemaConfig.executor = request => {
          requests.push(print(request.document) + inspect(request.variables));
          return execute(request);
        };
      },
    });
    const result = await normalizedExecutor({ schema, document: parse(query) });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        menuItems: menuItems.map(({ id, name, prepSequenceMultiLocationId }) => ({
          id,
          ...(query.includes('name') && { name }),
          ...(query.includes('prepSequence') && {
            prepSequence: { id: `seq-${prepSequenceMultiLocationId}` },
          }),
        })),
      },
    });
    expect(new Set(requests).size).toBe(requests.length);
    expect(requests).toHaveLength(count);
  });

  it('entity-level @defer stays gateway-owned even when the owning subgraph has defer: true', async () => {
    // Type-merge plans collect FieldNodes only, so the owning subgraph still
    // sees a plain `_entities` follow-up (no `@defer` on that selection).
    // `SubschemaConfig.defer` must not change that flush path.
    const kitchenQueries: string[] = [];
    const menusFetch = menusServer.fetch.bind(menusServer);
    const kitchenFetch = kitchenServer.fetch.bind(kitchenServer);
    await using menusExecutor = buildHTTPExecutor({
      endpoint: 'http://localhost:4003/graphql',
      fetch: menusFetch,
    });
    await using kitchenExecutor = buildHTTPExecutor({
      endpoint: 'http://localhost:4003/graphql',
      fetch: async (url, init) => {
        if (typeof init?.body === 'string') {
          kitchenQueries.push(init.body);
        }
        return kitchenFetch(url as any, init as any);
      },
    });
    const forwardedSchema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const isKitchen = subschemaConfig.name.toLowerCase() === 'kitchen';
        subschemaConfig.executor = isKitchen ? kitchenExecutor : menusExecutor;
        if (isKitchen) {
          subschemaConfig.defer = true;
        }
      },
    });

    const start = Date.now();
    const result = await normalizedExecutor({
      schema: forwardedSchema,
      document: parse(/* GraphQL */ `
        query {
          menuItems {
            id
            name
            ... on MenuItem @defer(label: "prep") {
              prepSequence {
                id
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    let initialPayload: ExecutionResult | undefined;
    for await (const value of result) {
      if (!initialPayload) {
        initialPayload = value;
        expect(Date.now() - start).toBeLessThan(slowSubgraphDelayMs);
      }
      values.push(value);
    }
    expect(initialPayload).toMatchObject({
      data: {
        menuItems: [
          { id: '1', name: 'Item 1' },
          { id: '2', name: 'Item 2' },
        ],
      },
      hasNext: true,
    });
    expect(kitchenQueries.length).toBeGreaterThan(0);
    if (!kitchenQueries.some(body => body.includes('prepSequence'))) {
      throw new Error(
        `expected kitchen _entities to request prepSequence, got:\n${kitchenQueries.join('\n')}`,
      );
    }
    // Entity follow-ups are not subgraph-forwarded.
    expect(kitchenQueries.some(body => body.includes('@defer'))).toBe(false);
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        menuItems: [
          { id: '1', name: 'Item 1', prepSequence: { id: 'seq-p1' } },
          { id: '2', name: 'Item 2', prepSequence: { id: 'seq-p2' } },
        ],
      },
    });
  });

  it('forwards a deferred field to its subgraph and loads one with @requires beside it', async () => {
    const queries: Record<string, string[]> = { menus: [], kitchen: [] };
    await using stack = new AsyncDisposableStack();
    const forwardedSchema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const name = subschemaConfig.name.toLowerCase();
        const server = name === 'kitchen' ? kitchenServer : menusServer;
        subschemaConfig.defer = name === 'menus';
        subschemaConfig.executor = stack.use(
          buildHTTPExecutor({
            endpoint: 'http://localhost:4003/graphql',
            fetch(url, init) {
              queries[name]!.push(String(init?.body));
              return server.fetch(url, init);
            },
          }),
        );
      },
    });
    const result = await normalizedExecutor({
      schema: forwardedSchema,
      document: parse('{ menuItems { id ... @defer { name prepSequence { id } } } }'),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    expect(values[0]).toEqual({ data: { menuItems: [{ id: '1' }, { id: '2' }] }, hasNext: true });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        menuItems: [
          { id: '1', name: 'Item 1', prepSequence: { id: 'seq-p1' } },
          { id: '2', name: 'Item 2', prepSequence: { id: 'seq-p2' } },
        ],
      },
    });
    expect(queries).toEqual({
      menus: [expect.stringMatching(/@defer\s*\{\s*name/)],
      kitchen: [expect.stringContaining('prepSequence')],
    });
  });
});

describe('Defer/Stream - scalar streaming via HTTP', () => {
  const letters = ['a', 'b', 'c', 'd', 'e'];

  // A minimal subgraph that exposes a [String!]! stream field - mirrors the
  // issue reproduction where `alphabet: [String!]!` is streamed via @stream.
  const alphabetSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          alphabet: [String!]!
        }
      `),
      resolvers: {
        Query: {
          alphabet: async function* alphabet() {
            for (const letter of letters) {
              yield letter;
            }
          },
        },
      },
    },
  ]);

  const alphabetServer = createYoga({
    logging: false,
    schema: alphabetSubgraph,
    plugins: [useDeferStream()],
  });

  const disposableStack = new AsyncDisposableStack();
  let schema: GraphQLSchema;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'alphabet', schema: alphabetSubgraph },
    ]);
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const origExecutor = disposableStack.use(
          buildHTTPExecutor({
            endpoint: 'http://localhost:4010/graphql',
            fetch: alphabetServer.fetch,
          }),
        );
        subschemaConfig.executor = async function alphabetExecutor(execReq) {
          const result = await origExecutor(execReq);
          if (process.env['DEBUG']) {
            console.log({
              document: print(execReq.document),
              result: inspect(result, false, Infinity),
            });
          }
          return result;
        };
      },
    });
  });

  afterAll(() => disposableStack.disposeAsync());

  it('streams [String!]! scalar list via @stream over HTTP', async () => {
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          alphabet @stream(initialCount: 1)
        }
      `),
    });
    assertAsyncIterable(result);
    const values = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${inspect(value.errors, false, Infinity)}`);
      }
      values.push(value);
    }
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult).toEqual({
      data: {
        alphabet: letters,
      },
    });
  });
});

describe('Defer / Stream with aliases that take the name of a field Mesh needs', () => {
  it.each([
    [
      'a key, before a deferred field',
      '{ part { num: label ... @defer { name } } }',
      { part: { num: 'Label p1', name: 'Name p1 d1' } },
    ],
    [
      'a key, from another subgraph',
      '{ part { num: name ... @defer { cost } } }',
      { part: { num: 'Name p1 d1', cost: 'Cost p1 10' } },
    ],
    [
      'a key, in the deferred fragment',
      '{ part { label ... @defer { num: name cost } } }',
      { part: { label: 'Label p1', num: 'Name p1 d1', cost: 'Cost p1 10' } },
    ],
    [
      'a key, when everything under the field is deferred',
      '{ part { ... @defer { num: name cost } } }',
      { part: { num: 'Name p1 d1', cost: 'Cost p1 10' } },
    ],
    [
      'an alias, when everything under the field is deferred',
      '{ part { ... @defer { num: label name } } }',
      { part: { num: 'Label p1', name: 'Name p1 d1' } },
    ],
    [
      'a nested key field',
      '{ part { depot { code: city } ... @defer { name } } }',
      { part: { depot: { code: 'City d1' }, name: 'Name p1 d1' } },
    ],
    [
      'a @requires field',
      '{ part { weight: label ... @defer { cost } } }',
      { part: { weight: 'Label p1', cost: 'Cost p1 10' } },
    ],
    [
      '__typename',
      '{ part { __typename: label ... @defer { name } } }',
      { part: { __typename: 'Label p1', name: 'Name p1 d1' } },
    ],
    [
      'a key of streamed entities',
      '{ parts @stream(initialCount: 1) { num: label name } }',
      {
        parts: [
          { num: 'Label p1', name: 'Name p1 d1' },
          { num: 'Label p2', name: 'Name p2 d2' },
        ],
      },
    ],
    [
      'one response name in two places',
      '{ part { x: label ... @defer { name } } parts { x: name } }',
      {
        part: { x: 'Label p1', name: 'Name p1 d1' },
        parts: [{ x: 'Name p1 d1' }, { x: 'Name p2 d2' }],
      },
    ],
    [
      'one response name in two places, one of them deferred',
      '{ parts { label: name } part { cost ... @defer { label } } }',
      {
        parts: [{ label: 'Name p1 d1' }, { label: 'Name p2 d2' }],
        part: { cost: 'Cost p1 10', label: 'Label p1' },
      },
    ],
    [
      'one response name in two places, one of them streamed',
      '{ part { x: name } parts @stream(initialCount: 1) { x: label cost } }',
      {
        part: { x: 'Name p1 d1' },
        parts: [
          { x: 'Label p1', cost: 'Cost p1 10' },
          { x: 'Label p2', cost: 'Cost p2 20' },
        ],
      },
    ],
  ])('returns the client field for %s', async (_, query, data) => {
    const { schema } = await createPartGateway();
    const result = await normalizedExecutor({ schema, document: parse(query), contextValue: {} });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({ data });
  });
});

describe('Defer/Stream with entity merges', () => {
  it('streams a list whose item fields come from another subgraph', async () => {
    const parts = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            part: Part
          }
          type Part @key(fields: "id") {
            id: ID!
            makers: [Maker]
          }
          type Maker @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Query: {
            part: () => ({ id: '1', makers: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] }),
          },
          Part: {
            __resolveReference: (part: { id: string }) => ({
              id: part.id,
              makers: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }],
            }),
          },
          Maker: {
            __resolveReference: (maker: { id: string }) => maker,
          },
        },
      },
    ]);
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Maker @key(fields: "id") {
            id: ID!
            title: String
          }
        `),
        resolvers: {
          Maker: {
            __resolveReference: (maker: { id: string }) => ({
              id: maker.id,
              title: `${maker.id}-title`,
            }),
          },
        },
      },
    ]);
    const requests: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { parts, catalog },
      onSubgraphExecute(subgraph, request) {
        requests.push(`${subgraph} ${print(request.document)}`);
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          part {
            makers @stream(initialCount: 1) {
              title
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${inspect(value.errors, false, Infinity)}`);
      }
      values.push(value);
    }
    expect(values[0]).toMatchObject({
      data: { part: { makers: [{ title: 'm1-title' }] } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        part: {
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      },
    });
    expect(requests.filter(query => query.includes('_entities')).join('\n')).not.toMatch(/@stream/);
  });
});

describe('Defer/Stream - list error paths', () => {
  it('reports each deferred list item error at its own path', async () => {
    const parts = [
      { id: '1', name: 'Bolt' },
      { id: '2', name: 'Nut' },
    ];
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            parts: [Part]
          }
          type Part @key(fields: "id") {
            id: ID!
            name: String
          }
        `),
        resolvers: {
          Query: { parts: () => [parts[0], null, parts[1]] },
          Part: {
            __resolveReference: (part: { id: string }) => parts.find(item => item.id === part.id),
          },
        },
      },
    ]);
    const inventory = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            ping: String
          }
          type Part @key(fields: "id") {
            id: ID!
            stock: Int
          }
        `),
        resolvers: {
          Query: { ping: () => 'ok' },
          Part: {
            __resolveReference: (part: { id: string }) => part,
            stock: () => {
              throw new Error('no stock');
            },
          },
        },
      },
    ]);
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'catalog', schema: catalog },
      { name: 'inventory', schema: inventory },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        subschemaConfig.executor = executorFromSchema(
          subschemaConfig.name === 'CATALOG' ? catalog : inventory,
        );
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ parts { id ... @defer { stock } } }'),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    const merged = mergeIncrementalResults(values);
    expect(merged.data).toEqual({
      parts: [{ id: '1', stock: null }, null, { id: '2', stock: null }],
    });
    expect(merged.errors?.map(error => error.path)).toEqual([
      ['parts', 0, 'stock'],
      ['parts', 2, 'stock'],
    ]);
  });
});

describe('Defer/Stream - deferred field whose name is another field alias', () => {
  const booksSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          book: Book
        }

        type Book @key(fields: "id") {
          id: ID!
          kind: String
        }
      `),
      resolvers: {
        Query: {
          book: () => ({ id: 'b1' }),
        },
        Book: {
          __resolveReference: () => ({ id: 'b1' }),
          kind: () => 'KIND',
        },
      },
    },
  ]);
  const catalogSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          catalogVersion: String
        }

        type Book @key(fields: "id") {
          id: ID!
          title: String
        }
      `),
      resolvers: {
        Query: {
          catalogVersion: () => 'v1',
        },
        Book: {
          __resolveReference: () => ({ id: 'b1' }),
          title: () => 'TITLE',
        },
      },
    },
  ]);
  const booksServer = createYoga({
    logging: false,
    schema: booksSubgraph,
    plugins: [useDeferStream()],
  });
  const catalogServer = createYoga({
    logging: false,
    schema: catalogSubgraph,
    plugins: [useDeferStream()],
  });
  const disposableStack = new AsyncDisposableStack();
  let schema: GraphQLSchema;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'books', schema: booksSubgraph },
      { name: 'catalog', schema: catalogSubgraph },
    ]);
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const subgraphName = subschemaConfig.name.toLowerCase();
        const server = subgraphName === 'books' ? booksServer : catalogServer;
        const origExecutor = disposableStack.use(
          buildHTTPExecutor({
            endpoint: `http://localhost/${subgraphName}/graphql`,
            fetch: server.fetch,
          }),
        );
        subschemaConfig.executor = execReq => origExecutor(execReq);
      },
    });
  });

  afterAll(() => disposableStack.disposeAsync());

  async function execute(query: string) {
    const result = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    if (!Array.isArray(result) && !(Symbol.asyncIterator in Object(result))) {
      return result as ExecutionResult;
    }
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      if (value.errors) {
        throw new Error(`Unexpected error: ${inspect(value.errors, false, Infinity)}`);
      }
      values.push(value);
    }
    return mergeIncrementalResults(values);
  }

  it('returns the deferred title when a sibling alias reuses that name', async () => {
    await expect(execute('{ book { id title: kind ... @defer { x: title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'KIND', x: 'TITLE' } },
    });
  });

  it('returns the same title without the alias and without @defer', async () => {
    await expect(execute('{ book { id kind ... @defer { title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', kind: 'KIND', title: 'TITLE' } },
    });
    await expect(execute('{ book { id title: kind x: title } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'KIND', x: 'TITLE' } },
    });
  });
});
