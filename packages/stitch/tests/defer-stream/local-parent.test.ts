import { parse, print, type GraphQLSchema } from 'graphql';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { wrapSchema } from '@graphql-tools/wrap';
import { stitchSchemas } from '../../src/index.js';
import { collectIncremental, createHoldGate, mergeIncrementalResults } from './helpers.js';

describe('deferred resolvers that read their parent', () => {
  const parentSchema = () =>
    makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          user: User
          users: [User!]
          node: Node
        }
        type Mutation {
          save: User
        }
        interface Node {
          id: ID!
        }
        type User implements Node {
          id: ID!
          name: String
          nick: String
          address: Address
        }
        type Address {
          city: String
          label: String
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1', name: 'Ada', address: { city: 'Paris' } }),
          users: () => [{ id: '1', name: 'Ada', address: { city: 'Paris' } }],
          node: () => ({ id: '1', name: 'Ada', address: { city: 'Paris' } }),
        },
        Mutation: {
          save: () => ({ id: '1', name: 'Ada', address: { city: 'Paris' } }),
        },
        Node: {
          __resolveType: () => 'User',
        },
        User: {
          nick: (user: { name?: string }) => `${user.name}!`,
        },
        Address: {
          label: (address: { city?: string }) => `${address.city}!`,
        },
      },
    });

  async function merged(schema: GraphQLSchema, source: string) {
    const result = await normalizedExecutor({
      schema,
      document: parse(source),
    });
    const { values } = await collectIncremental(result);
    return mergeIncrementalResults(values);
  }

  it('gives a deferred resolver the same parent as the query without @defer', async () => {
    const schema = parentSchema();
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const plain = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        {
          user {
            id
            nick
          }
        }
      `),
    });
    const deferred = await merged(
      gatewaySchema,
      /* GraphQL */ `
        {
          user {
            id
            ... @defer {
              nick
            }
          }
        }
      `,
    );
    expect(plain).toEqual({ data: { user: { id: '1', nick: 'Ada!' } } });
    expect(deferred).toEqual(plain);
  });

  it('keeps the parent when the client aliases the field the resolver reads', async () => {
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema: parentSchema() }] });
    expect(
      await merged(
        gatewaySchema,
        /* GraphQL */ `
          {
            user {
              id
              name: id
              ... @defer {
                nick
              }
            }
          }
        `,
      ),
    ).toEqual({ data: { user: { id: '1', name: '1', nick: 'Ada!' } } });
  });

  it('resolves deferred fields on nested objects, lists, interfaces and mutations', async () => {
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema: parentSchema() }] });
    expect(
      await merged(
        gatewaySchema,
        /* GraphQL */ `
          {
            user {
              id
              address {
                city
                ... @defer {
                  label
                }
              }
            }
            users {
              id
              ... @defer {
                nick
              }
            }
            node {
              id
              ... @defer {
                ... on User {
                  nick
                }
              }
            }
          }
        `,
      ),
    ).toEqual({
      data: {
        user: { id: '1', address: { city: 'Paris', label: 'Paris!' } },
        users: [{ id: '1', nick: 'Ada!' }],
        node: { id: '1', nick: 'Ada!' },
      },
    });
    expect(
      await merged(
        gatewaySchema,
        /* GraphQL */ `
          mutation {
            save {
              id
              ... @defer {
                nick
              }
            }
          }
        `,
      ),
    ).toEqual({ data: { save: { id: '1', nick: 'Ada!' } } });
  });

  it('still flushes the first payload before a slow deferred local field', async () => {
    const gate = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          user: User
        }
        type User {
          id: ID!
          name: String
          slow: String
        }
      `,
      resolvers: {
        Query: { user: () => ({ id: '1', name: 'Ada' }) },
        User: {
          slow: async (user: { name?: string }) => {
            await gate.hold;
            return user.name;
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        {
          user {
            id
            ... @defer {
              slow
            }
          }
        }
      `),
    });
    const { values } = await collectIncremental(result, gate.release);
    expect(values[0]).toMatchObject({
      data: { user: { id: '1' } },
      hasNext: true,
    });
    expect(values.length).toBeGreaterThan(1);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { user: { id: '1', slow: 'Ada' } },
    });
  });

  it('requests deferred fields with the parent when the subschema has its own executor', async () => {
    const schema = parentSchema();
    const requests: string[] = [];
    const execute = executorFromSchema(schema);
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          executor: request => {
            requests.push(
              typeof request.document === 'string' ? request.document : print(request.document),
            );
            return execute(request);
          },
        },
      ],
    });
    const deferred = await merged(
      gatewaySchema,
      /* GraphQL */ `
        {
          user {
            id
            ... @defer {
              nick
            }
          }
        }
      `,
    );
    expect(deferred).toEqual({ data: { user: { id: '1', nick: 'Ada!' } } });
    expect(requests.join('\n')).toContain('nick');
    expect(requests.join('\n')).not.toContain('@defer');
  });

  it.each([
    '{ users @stream(initialCount: 1) { id ... @defer { nick } } }',
    '{ users @stream(if: false) { id ... @defer { nick } } }',
  ])('gives a deferred resolver its parent when the root list is streamed: %s', async query => {
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema: parentSchema() }] });
    expect(await merged(gatewaySchema, query)).toEqual({
      data: { users: [{ id: '1', nick: 'Ada!' }] },
    });
  });

  it('gives a wrapped schema the same deferred parent', async () => {
    const wrapped = wrapSchema({ schema: parentSchema() });
    expect(
      await merged(
        wrapped,
        /* GraphQL */ `
          {
            user {
              id
              ... @defer {
                nick
              }
            }
          }
        `,
      ),
    ).toEqual({ data: { user: { id: '1', nick: 'Ada!' } } });
  });
});
