import { graphql, GraphQLError, parse, subscribe, type ExecutionResult } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema } from '../src/backbone/index.js';
import { setStitchPublishResult } from '../src/backbone/pubsub/publish/plan.js';
import { stitchSchemas } from '../src/stitchSchemas.js';

const people: Record<string, any> = {
  '1': {
    id: '1',
    name: 'Remote',
    surname: 'RemoteSurname',
    friend: { id: '2', name: 'FriendName', surname: 'FriendSurname' },
  },
};

function createRemoteSubschema(
  personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]),
) {
  return {
    schema: makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Person {
          id: ID!
          name: String
          surname: String
          friend: Person
        }
        type Query {
          personById(id: ID!): Person
        }
      `,
      resolvers: {
        Query: { personById },
      },
    }),
    merge: {
      Person: {
        fieldName: 'personById',
        args: (originalResult: any) => ({ id: originalResult.id }),
        selectionSet: '{ id }',
      },
    },
  };
}

describe('local fields returning merged types', () => {
  it('resolves a mix of local and remote fields from a key-only local result', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            name
            surname
          }
        }
      `,
    });
    // name comes from the local resolver, surname from the remote subschema
    expect(result).toEqual({
      data: { getPerson: { name: 'Joe', surname: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('does not delegate when the payload and local resolvers cover the request', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            id
            name
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { id: '1', name: 'Joe' } },
    });
    expect(personById).not.toHaveBeenCalled();
  });

  it('resolves aliased fields from the payload without delegating', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1', name: 'Local' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
          }
        }
      `,
    });
    expect(result).toEqual({ data: { getPerson: { fullName: 'Local' } } });
    expect(personById).not.toHaveBeenCalled();
  });

  it('resolves aliased fields from local resolvers and delegates the rest', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
            familyName: surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { fullName: 'Joe', familyName: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('resolves aliased payload fields to null once delegation happens', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1', name: 'Local' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
            familyName: surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { fullName: 'Local', familyName: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('resolves aliases on nested payload objects to null once delegation happens', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({
            id: '1',
            friend: { id: '2', name: 'LocalFriend' },
          }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            friend {
              nick: name
              surname
            }
          }
        }
      `,
    });
    expect(result).toEqual({
      data: {
        getPerson: {
          friend: { nick: 'LocalFriend', surname: 'FriendSurname' },
        },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('hydrates a typeDefs-defined field through the default resolver', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        type Query {
          personCreated: PersonCreated
        }
        type PersonCreated {
          person: Person
          cursor: String
        }
      `,
      resolvers: {
        Query: {
          personCreated: () => ({ person: { id: '1' }, cursor: 'c1' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personCreated {
            person {
              name
              surname
            }
            cursor
          }
        }
      `,
    });
    expect(result).toEqual({
      data: {
        personCreated: {
          person: { name: 'Remote', surname: 'RemoteSurname' },
          cursor: 'c1',
        },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('does not delegate when the local result already satisfies the request', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({
            id: '1',
            name: 'Local',
            surname: 'LocalSurname',
          }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            name
            surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { name: 'Local', surname: 'LocalSurname' } },
    });
    expect(personById).not.toHaveBeenCalled();
  });

  it('treats a subscription payload as the field value when no resolve is given', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        type Subscription {
          personCreated: PersonCreated
        }
        type PersonCreated {
          person: Person
          cursor: String
        }
      `,
      resolvers: {
        Subscription: {
          personCreated: {
            async *subscribe() {
              yield { personCreated: { person: { id: '1' }, cursor: 'c1' } };
            },
          },
        },
      },
    });
    const sub = (await subscribe({
      schema: stitchedSchema,
      document: parse(/* GraphQL */ `
        subscription {
          personCreated {
            person {
              name
            }
            cursor
          }
        }
      `),
    })) as AsyncIterableIterator<ExecutionResult>;
    const first = await sub.next();
    expect(first.value).toEqual({
      data: {
        personCreated: { person: { name: 'Remote' }, cursor: 'c1' },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('hydrates partial results of a user resolver overriding a subschema field', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      resolvers: {
        Query: {
          // takes over the proxied field, but only returns the key
          personById: (_root: unknown, { id }: { id: string }) => ({ id }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personById(id: "1") {
            name
            surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { personById: { name: 'Remote', surname: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('keeps the proxying resolver of subschema fields without local resolvers', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personById(id: "1") {
            id
            name
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { personById: { id: '1', name: 'Remote' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });
});

describe('client aliases that take a name Stitching needs', () => {
  it('runs a local resolver once when the field is selected under a key name', async () => {
    let calls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Item {
                id: ID!
                title: String
              }
              type Query {
                item: Item
              }
            `,
            resolvers: { Query: { item: () => ({ id: '1', title: 'Title' }) } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Item {
          label: String
        }
      `,
      resolvers: {
        Item: {
          label: () => {
            calls += 1;
            return `Label ${calls}`;
          },
        },
      },
    });
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse('{ item { id: label title } }'),
      context: {},
    });
    expect(result).toEqual({ data: { item: { id: 'Label 1', title: 'Title' } } });
    expect(calls).toBe(1);
  });

  it('keeps the deeper path of an error thrown by a local resolver', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Item {
                id: ID!
                title: String
              }
              type Query {
                item: Item
              }
            `,
            resolvers: {
              Query: { item: () => ({ id: '1', title: 'Title' }) },
            },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Item {
          note: String
        }
      `,
      resolvers: {
        Item: {
          note: (parent, args, context, info) => {
            void parent;
            void args;
            void context;
            const path: Array<string | number> = [];
            for (let node = info.path; node; node = node.prev) {
              path.unshift(node.key);
            }
            throw new GraphQLError('missing name', { path: [...path, 'name'] });
          },
        },
      },
    });
    const execute = getBackboneExecutorBySchema(schema);
    const plain = (await execute({
      document: parse('{ item { title other: note } }'),
      context: {},
    })) as ExecutionResult;
    const aliased = (await execute({
      document: parse('{ item { title id: note } }'),
      context: {},
    })) as ExecutionResult;

    expect(plain.errors?.[0]?.path).toEqual(['item', 'other', 'name']);
    expect(aliased.errors?.[0]?.path).toEqual(['item', 'id', 'name']);
  });

  it('treats input object fields in either order as the same selection', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              input Options {
                a: Int
                b: Int
              }
              type Detail {
                left: String
                right: String
              }
              type Item {
                id: ID!
                details(options: Options): Detail
              }
              type Query {
                item: Item
              }
            `,
            resolvers: {
              Query: {
                item: () => ({ id: '1', details: { left: 'L', right: 'R' } }),
              },
              Item: {
                details: (item: { details: { left: string; right: string } }) => item.details,
              },
            },
          }),
        },
      ],
    });
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        item {
          id: details(options: { a: 1, b: 2 }) { left }
          id: details(options: { b: 2, a: 1 }) { right }
        }
      }`),
      context: {},
    });
    expect(result).toEqual({ data: { item: { id: { left: 'L', right: 'R' } } } });
  });

  it('returns an execution error for a subscription when the schema has no subscription root', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse('subscription { ping }'),
      context: {},
    })) as ExecutionResult;
    expect(result.data ?? null).toBeNull();
    expect(result.errors?.length).toBeGreaterThan(0);
  });

  it('leaves keys inside a JSON scalar unchanged in published mutation data', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              scalar JSON
              type Item {
                id: ID!
                title: String
                meta: JSON
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: Item @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: { item: () => ({ id: '1', title: 'Title', meta: {} }) },
              Mutation: {
                touch: () => ({
                  id: '1',
                  title: 'Title',
                  meta: { __stitch_alias_id: 'payload', id: 'keep' },
                }),
              },
              JSON: {
                __serialize: (value: unknown) => value,
                __parseValue: (value: unknown) => value,
                __parseLiteral: () => null,
              },
            },
          }),
        },
      ],
    });
    let raw: Record<string, unknown> | undefined;
    const context = {};
    setStitchPublishResult(context, args => {
      raw = args.rawData;
    });
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse('mutation { touch { id: title meta } }'),
      context,
    });
    expect(result).toEqual({
      data: { touch: { id: 'Title', meta: { __stitch_alias_id: 'payload', id: 'keep' } } },
    });
    expect(raw).toMatchObject({
      touch: { meta: { __stitch_alias_id: 'payload', id: 'keep' } },
    });
  });
});
