import { buildSchema, graphql, GraphQLError, GraphQLSchema, parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '@graphql-tools/stitch';
import { assertSome, type ExecutionResult, type Executor } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../src/backbone/index.js';

describe('merge failures', () => {
  const firstSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Thing {
        id: ID!
        name: String!
      }
      type Query {
        thing(id: ID!): Thing
      }
    `,
    resolvers: {
      Query: {
        thing: (_root, { id }) => ({ id, name: 'The Thing' }),
      },
    },
  });

  const getGatewaySchema = (secondSchema: GraphQLSchema): GraphQLSchema =>
    stitchSchemas({
      subschemas: [
        {
          schema: firstSchema,
          merge: {
            Thing: {
              selectionSet: '{ id }',
              fieldName: 'thing',
              args: ({ id }) => ({ id }),
            },
          },
        },
        {
          schema: secondSchema,
          merge: {
            Thing: {
              selectionSet: '{ id }',
              fieldName: '_thing',
              args: ({ id }) => ({ id }),
            },
          },
        },
      ],
    });

  it('proxies merged errors', async () => {
    const secondSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          description: String!
        }
        type Query {
          _thing(id: ID!): Thing
        }
      `,
      resolvers: {
        Query: {
          _thing: () => new Error('unable to produce the thing'),
        },
      },
    });

    const gatewaySchema = getGatewaySchema(secondSchema);

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          thing(id: 23) {
            id
            name
            description
          }
        }
      `,
    });

    const expectedResult: ExecutionResult = {
      data: { thing: null },
      errors: [
        new GraphQLError('unable to produce the thing', {
          path: ['thing', 'description'],
        }),
      ],
    };

    expect(result).toEqual(expectedResult);
  });

  test('proxies merged error arrays', async () => {
    const schema1 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          name: String
          desc: String
        }
        type Query {
          things(ids: [ID!]!): [Thing]!
        }
      `,
      resolvers: {
        Query: {
          things: () => [new Error('no thing')],
        },
      },
    });

    const schema2 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type ParentThing {
          thing: Thing
        }
        type Thing {
          id: ID!
        }
        type Query {
          parent: ParentThing
        }
      `,
      resolvers: {
        Query: {
          parent: () => ({ thing: { id: 23 } }),
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: schema1,
          merge: {
            Thing: {
              selectionSet: '{ id }',
              fieldName: 'things',
              key: ({ id }) => id,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
        {
          schema: schema2,
        },
      ],
    });

    const stitchedResult = await graphql({
      schema: stitchedSchema,
      source: '{ parent { thing { name desc id } } }',
    });
    assertSome(stitchedResult.errors);
    expect(stitchedResult.errors.map(e => ({ message: e.message, path: e.path }))).toEqual([
      { message: 'no thing', path: ['parent', 'thing', 'name'] },
      { message: 'no thing', path: ['parent', 'thing', 'desc'] },
    ]);
  });

  test('proxies GraphQLError list-slot errors onto selected leaves', async () => {
    // Mirrors schema-stitching type-merging-arrays: a batched manufacturers(ids)
    // resolver returns GraphQLError for a missing id. graphql-js turns that into
    // data[null] + errors[{ path: [manufacturers, 0] }]; the gateway must keep
    // the original message/extensions on the selected non-null leaf path.
    const manufacturers = [
      { id: '1', name: 'Apple' },
      { id: '2', name: 'Macmillan' },
    ];
    const products = [{ upc: '6', name: 'Baseball Glove', manufacturerId: '99' }];

    const manufacturersSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Manufacturer {
          id: ID!
          name: String!
        }
        type Query {
          manufacturers(ids: [ID!]!): [Manufacturer]!
        }
      `,
      resolvers: {
        Query: {
          manufacturers: (_root, { ids }) =>
            ids.map((id: string) => {
              const found = manufacturers.find(m => m.id === id);
              return (
                found ??
                new GraphQLError('Record not found', {
                  extensions: { code: 'NOT_FOUND' },
                })
              );
            }),
        },
      },
    });

    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          upc: ID!
          name: String
          manufacturer: Manufacturer
        }
        type Manufacturer {
          id: ID!
        }
        type Query {
          products(upcs: [ID!]!): [Product]!
        }
      `,
      resolvers: {
        Query: {
          products: (_root, { upcs }) =>
            upcs.map((upc: string) => products.find(p => p.upc === upc) ?? null),
        },
        Product: {
          manufacturer: product => ({ id: product.manufacturerId }),
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: productsSchema,
        },
        {
          schema: manufacturersSchema,
          merge: {
            Manufacturer: {
              selectionSet: '{ id }',
              fieldName: 'manufacturers',
              key: ({ id }) => id,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          products(upcs: ["6"]) {
            upc
            name
            manufacturer {
              name
            }
          }
        }
      `,
    });

    expect(result).toMatchObject({
      data: {
        products: [
          {
            upc: '6',
            name: 'Baseball Glove',
            manufacturer: null,
          },
        ],
      },
      errors: [
        {
          message: 'Record not found',
          path: ['products', 0, 'manufacturer', 'name'],
          extensions: { code: 'NOT_FOUND' },
        },
      ],
    });
  });

  test('preserves extensions from plain formatted list-slot errors', async () => {
    // Custom executors may return GraphQLFormattedError-shaped plain objects
    // (not instanceof GraphQLError). Leaf expansion must keep message/extensions.
    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          upc: ID!
          name: String
          manufacturer: Manufacturer
        }
        type Manufacturer {
          id: ID!
        }
        type Query {
          products(upcs: [ID!]!): [Product]!
        }
      `,
      resolvers: {
        Query: {
          products: () => [{ upc: '6', name: 'Baseball Glove', manufacturer: { id: '99' } }],
        },
      },
    });

    const manufacturersSchema = buildSchema(/* GraphQL */ `
      type Manufacturer {
        id: ID!
        name: String!
      }
      type Query {
        manufacturers(ids: [ID!]!): [Manufacturer]!
      }
    `);

    const manufacturersExecutor: Executor = () =>
      ({
        data: { manufacturers: [null] },
        errors: [
          {
            message: 'Record not found',
            path: ['manufacturers', 0],
            extensions: { code: 'NOT_FOUND' },
          } as unknown as GraphQLError,
        ],
      }) as ExecutionResult;

    const gatewaySchema = stitchSchemas({
      subschemas: [
        { schema: productsSchema },
        {
          schema: manufacturersSchema,
          executor: manufacturersExecutor,
          merge: {
            Manufacturer: {
              selectionSet: '{ id }',
              fieldName: 'manufacturers',
              key: ({ id }) => id,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          products(upcs: ["6"]) {
            manufacturer {
              name
            }
          }
        }
      `,
    });

    expect(result).toMatchObject({
      data: {
        products: [{ manufacturer: null }],
      },
      errors: [
        {
          message: 'Record not found',
          path: ['products', 0, 'manufacturer', 'name'],
          extensions: { code: 'NOT_FOUND' },
        },
      ],
    });
  });

  test('preserves locations when remapping lean batch merge errors', async () => {
    // Gateway timeout / retry / demand-control regressions on the backbone lean
    // schedule: subgraph errors must keep positions while path remaps onto the
    // gateway leaf (field-null, not root-null).
    const productsSchema = buildSchema(/* GraphQL */ `
      type Product {
        upc: ID!
        name: String
        manufacturer: Manufacturer
      }
      type Manufacturer {
        id: ID!
      }
      type Query {
        products(upcs: [ID!]!): [Product]!
      }
    `);
    const manufacturersSchema = buildSchema(/* GraphQL */ `
      scalar _Any
      union _Entity = Manufacturer
      type Manufacturer {
        id: ID!
        name: String
      }
      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
      }
    `);

    const productsExecutor: Executor = async () =>
      ({
        data: {
          products: [
            {
              __typename: 'Product',
              upc: '6',
              name: 'Glove',
              manufacturer: { __typename: 'Manufacturer', id: '99' },
            },
          ],
        },
      }) as ExecutionResult;
    const manufacturersExecutor: Executor = async () =>
      ({
        data: { _entities: [null] },
        errors: [
          new GraphQLError('upstream timeout', {
            path: ['_entities', 0, 'name'],
            positions: [42],
            extensions: { code: 'TIMEOUT' },
          }),
        ],
      }) as ExecutionResult;

    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'products',
          schema: productsSchema,
          executor: productsExecutor,
        },
        {
          name: 'manufacturers',
          schema: manufacturersSchema,
          executor: manufacturersExecutor,
          merge: {
            Manufacturer: {
              selectionSet: '{ id }',
              fieldName: '_entities',
              key: ({ id, __typename }: { id: string; __typename?: string }) => ({
                __typename: __typename ?? 'Manufacturer',
                id,
              }),
              argsFromKeys: (representations: readonly unknown[]) => ({ representations }),
            },
          },
        },
      ],
    });

    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document: parse(/* GraphQL */ `
        query {
          products(upcs: ["6"]) {
            name
            manufacturer {
              id
              name
            }
          }
        }
      `),
      context: {},
    })) as ExecutionResult;

    expect(result.data).toEqual({
      products: [{ name: 'Glove', manufacturer: { id: '99', name: null } }],
    });
    assertSome(result.errors);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.message).toBe('upstream timeout');
    expect(result.errors[0]!.path).toEqual(['products', 0, 'manufacturer', 'name']);
    expect(result.errors[0]!.positions).toEqual([42]);
    expect(result.errors[0]!.extensions?.code).toBe('TIMEOUT');
  });

  test('keeps originalError for ordinary Error merge failures', async () => {
    const firstSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          name: String!
        }
        type Query {
          thing(id: ID!): Thing
        }
      `,
      resolvers: {
        Query: {
          thing: (_root, { id }) => ({ id, name: 'The Thing' }),
        },
      },
    });

    const secondSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          description: String!
        }
        type Query {
          _thing(id: ID!): Thing
        }
      `,
      resolvers: {
        Query: {
          _thing: () => {
            throw new Error('internal detail');
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: firstSchema,
          merge: {
            Thing: {
              selectionSet: '{ id }',
              fieldName: 'thing',
              args: ({ id }) => ({ id }),
            },
          },
        },
        {
          schema: secondSchema,
          merge: {
            Thing: {
              selectionSet: '{ id }',
              fieldName: '_thing',
              args: ({ id }) => ({ id }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          thing(id: 23) {
            id
            name
            description
          }
        }
      `,
    });

    assertSome(result.errors);
    const stamped = result.errors.find(e => e.message === 'internal detail');
    expect(stamped).toBeDefined();
    expect(stamped?.originalError).toBeInstanceOf(Error);
    expect(stamped?.originalError?.message).toBe('internal detail');
  });

  it('proxies inappropriate null', async () => {
    const secondSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          description: String!
        }
        type Query {
          _thing(id: ID!): Thing
        }
      `,
      resolvers: {
        Query: {
          _thing: () => null,
        },
      },
    });

    const gatewaySchema = getGatewaySchema(secondSchema);

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          thing(id: 23) {
            id
            name
            description
          }
        }
      `,
    });

    expect(result).toMatchObject({
      data: { thing: null },
      errors: [
        {
          message: 'Cannot return null for non-nullable field Thing.description.',
          path: ['thing', 'description'],
        },
      ],
    });
  });

  it('proxies errors on object', async () => {
    const secondSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Thing {
          id: ID!
          description: String!
        }
        type Query {
          _thing(id: ID!): Thing
        }
      `,
      resolvers: {
        Query: {
          _thing: () => ({}),
        },
      },
    });

    const gatewaySchema = getGatewaySchema(secondSchema);

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          thing(id: 23) {
            id
            name
            description
          }
        }
      `,
    });

    expect(result).toMatchObject({
      data: { thing: null },
      errors: [
        {
          message: 'Cannot return null for non-nullable field Thing.description.',
          path: ['thing', 'description'],
          locations: [{ line: 6, column: 13 }],
        },
      ],
    });
  });
});

describe('nullable merging', () => {
  test('works for asymmetric record sets', async () => {
    const users = [
      { id: '1', username: 'hanshotfirst' },
      { id: '2', username: 'bigvader23' },
      { id: '3', username: 'yodamecrazy' },
    ];

    const usersSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          username: String!
        }
        type Query {
          users(ids: [ID!]!): [User]!
        }
      `,
      resolvers: {
        Query: {
          users: (_root, { ids }) => ids.map((id: string) => users.find(u => u.id === id)),
        },
      },
    });

    const appUserSettings = [
      { id: '1', user_id: '1', appSetting1: 'yes', appSetting2: true },
      { id: '2', user_id: '3', appSetting1: 'no', appSetting2: false },
    ];

    const appSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          appSetting1: String
          appSetting2: Boolean
        }
        type Query {
          _users(ids: [ID!]!): [User]!
        }
      `,
      resolvers: {
        Query: {
          _users: (_root, { ids }) =>
            ids.map((id: string) => {
              const userSettings = appUserSettings.find(u => u.user_id === id);
              return userSettings ? { ...userSettings, id } : null;
            }),
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: usersSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'users',
              key: ({ id }) => id,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
        {
          schema: appSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: '_users',
              key: ({ id }) => id,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          users(ids: [1, 2, 3]) {
            id
            username
            appSetting1
            appSetting2
          }
        }
      `,
    });

    const expectedResult = {
      data: {
        users: [
          {
            id: '1',
            username: 'hanshotfirst',
            appSetting1: 'yes',
            appSetting2: true,
          },
          {
            id: '2',
            username: 'bigvader23',
            appSetting1: null,
            appSetting2: null,
          },
          {
            id: '3',
            username: 'yodamecrazy',
            appSetting1: 'no',
            appSetting2: false,
          },
        ],
      },
    };

    expect(result).toEqual(expectedResult);
  });
});

/**
 * When a merged field is only reachable via a merge key that nothing ever
 * produces, leftover resolution used to return a deferred promise that never
 * settled and the request hung idle. After leftover work drains, that deferred
 * must be rejected so the query completes with a field error instead.
 */
describe('leftover work-queue drain', () => {
  it('settles unresolvable leftover fields instead of hanging', async () => {
    const usersSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String!
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_root, { id }) => ({ id, name: 'Ada' }),
        },
      },
    });

    // Nullable bio so a field error does not null-bubble the whole User.
    const profilesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          email: ID!
          bio: String
        }
        type Query {
          _userByEmail(email: ID!): User
        }
      `,
      resolvers: {
        Query: {
          _userByEmail: (_root, { email }) => ({ email, bio: 'hello' }),
        },
      },
    });

    const gateway = stitchSchemas({
      subschemas: [
        {
          name: 'users',
          schema: usersSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'user',
              args: ({ id }) => ({ id }),
            },
          },
        },
        {
          name: 'profiles',
          schema: profilesSchema,
          merge: {
            User: {
              // Reachable only via email, which no subschema ever produces.
              selectionSet: '{ email }',
              fieldName: '_userByEmail',
              args: ({ email }) => ({ email }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gateway,
      source: /* GraphQL */ `
        query {
          user(id: "1") {
            id
            name
            bio
          }
        }
      `,
    });

    expect(result.data).toEqual({
      user: {
        id: '1',
        name: 'Ada',
        bio: null,
      },
    });
    expect(result.errors).toBeDefined();
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]!.extensions?.['code']).toBe('SATISFIABILITY_ERROR');
    expect(result.errors![0]!.path).toEqual(['user', 'bio']);
    expect(result.errors![0]!.message).toBe(
      [
        'The following field cannot be satisfied by the subschemas:',
        '{',
        '  user {',
        '    bio',
        '  }',
        '}',
        'because:',
        '- from subschema "users":',
        '  - cannot find field "User.bio".',
        '  - cannot move to subschema "profiles" using key fields { email } of "User"; the key field(s) cannot be resolved from subschema "users".',
      ].join('\n'),
    );
    // a hang here means the leftover deferred was not settled by the work-queue drain
  }, 2000);

  it('still resolves reachable merged fields', async () => {
    const usersSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String!
          email: ID!
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_root, { id }) => ({
            id,
            name: 'Ada',
            email: 'ada@example.com',
          }),
        },
      },
    });

    const profilesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          email: ID!
          bio: String!
        }
        type Query {
          _userByEmail(email: ID!): User
        }
      `,
      resolvers: {
        Query: {
          _userByEmail: (_root, { email }) => ({ email, bio: 'hello' }),
        },
      },
    });

    const gateway = stitchSchemas({
      subschemas: [
        {
          schema: usersSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'user',
              args: ({ id }) => ({ id }),
            },
          },
        },
        {
          schema: profilesSchema,
          merge: {
            User: {
              selectionSet: '{ email }',
              fieldName: '_userByEmail',
              args: ({ email }) => ({ email }),
            },
          },
        },
      ],
    });

    const result = await graphql({
      schema: gateway,
      source: /* GraphQL */ `
        query {
          user(id: "1") {
            id
            name
            bio
          }
        }
      `,
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        id: '1',
        name: 'Ada',
        bio: 'hello',
      },
    });
  });
});
