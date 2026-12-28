import {
  buildSchema,
  execute,
  graphql,
  GraphQLError,
  GraphQLScalarType,
  parse,
  type GraphQLSchema,
} from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import { assertSome, type ExecutionResult, type Executor } from '@graphql-tools/utils';
import { fakeRejectPromise } from '@whatwg-node/promise-helpers';

describe('passes along errors for missing fields on list', () => {
  test('if non-null', async () => {
    const typeDefs = /* GraphQL */ `
      type Query {
        getOuter: Outer
      }
      type Outer {
        innerList: [Inner!]!
      }
      type Inner {
        mandatoryField: String!
      }
    `;

    const schema = makeExecutableSchema({
      typeDefs,
      resolvers: {
        Query: {
          getOuter: () => ({
            innerList: [{ mandatoryField: 'test' }, {}],
          }),
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [schema],
    });

    const query = '{ getOuter { innerList { mandatoryField } } }';
    const originalResult = await graphql({ schema, source: query });
    const stitchedResult = await graphql({
      schema: stitchedSchema,
      source: query,
    });
    expect(stitchedResult).toEqual(originalResult);
    assertSome(stitchedResult.errors);
    assertSome(originalResult.errors);
    expect(stitchedResult.errors[0]?.path).toEqual(originalResult.errors[0]?.path);
  });

  test('even if nullable', async () => {
    const typeDefs = /* GraphQL */ `
      type Query {
        getOuter: Outer
      }
      type Outer {
        innerList: [Inner]!
      }
      type Inner {
        mandatoryField: String!
      }
    `;

    const schema = makeExecutableSchema({
      typeDefs,
      resolvers: {
        Query: {
          getOuter: () => ({
            innerList: [{ mandatoryField: 'test' }, {}],
          }),
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [schema],
    });

    const query = '{ getOuter { innerList { mandatoryField } } }';
    const originalResult = await graphql({ schema, source: query });
    const stitchedResult = await graphql({
      schema: stitchedSchema,
      source: query,
    });
    expect(stitchedResult).toEqual(originalResult);
    assertSome(originalResult.errors);
    assertSome(stitchedResult.errors);
    expect(stitchedResult.errors[0]?.path).toEqual(originalResult.errors[0]?.path);
  });
});

describe('passes along errors when list field errors', () => {
  test('if non-null', async () => {
    const typeDefs = /* GraphQL */ `
      type Query {
        getOuter: Outer
      }
      type Outer {
        innerList: [Inner!]!
      }
      type Inner {
        mandatoryField: String!
      }
    `;

    const schema = makeExecutableSchema({
      typeDefs,
      resolvers: {
        Query: {
          getOuter: () => ({
            innerList: [{ mandatoryField: 'test' }, new Error('test')],
          }),
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [schema],
    });

    const query = '{ getOuter { innerList { mandatoryField } } }';
    const originalResult = await graphql({ schema, source: query });
    const stitchedResult = await graphql({
      schema: stitchedSchema,
      source: query,
    });
    expect(stitchedResult).toEqual(originalResult);
    assertSome(stitchedResult.errors);
    assertSome(originalResult.errors);
    expect(stitchedResult.errors[0]?.path).toEqual(originalResult.errors[0]?.path);
  });

  test('even if nullable', async () => {
    const typeDefs = /* GraphQL */ `
      type Query {
        getOuter: Outer
      }
      type Outer {
        innerList: [Inner]!
      }
      type Inner {
        mandatoryField: String!
      }
    `;

    const schema = makeExecutableSchema({
      typeDefs,
      resolvers: {
        Query: {
          getOuter: () => ({
            innerList: [{ mandatoryField: 'test' }, new Error('test')],
          }),
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [schema],
    });

    const query = '{ getOuter { innerList { mandatoryField } } }';
    const originalResult = await graphql({ schema, source: query });
    const stitchedResult = await graphql({
      schema: stitchedSchema,
      source: query,
    });
    expect(stitchedResult).toEqual(originalResult);
    assertSome(stitchedResult.errors);
    assertSome(originalResult.errors);
    expect(stitchedResult.errors[0]?.path).toEqual(originalResult.errors[0]?.path);
  });

  describe('passes along correct error when there are two non-null fields', () => {
    test('should work', async () => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            getBoth: Both
          }
          type Both {
            mandatoryField1: String!
            mandatoryField2: String!
          }
        `,
        resolvers: {
          Query: {
            getBoth: () => ({ mandatoryField1: 'test' }),
          },
        },
      });

      const stitchedSchema = stitchSchemas({
        subschemas: [schema],
      });

      const query = '{ getBoth { mandatoryField1 mandatoryField2 } }';
      const originalResult = await graphql({ schema, source: query });
      const stitchedResult = await graphql({
        schema: stitchedSchema,
        source: query,
      });
      expect(stitchedResult).toEqual(originalResult);
      assertSome(stitchedResult.errors);
      assertSome(originalResult.errors);
      expect(stitchedResult.errors[0]?.path).toEqual(originalResult.errors[0]?.path);
    });
  });
});

describe('passes along errors for remote schemas', () => {
  it('it works', async () => {
    const typeDefs = /* GraphQL */ `
      type Test {
        field: String!
      }

      type Query {
        test: Test!
      }
    `;

    const schema = buildSchema(typeDefs);

    const executor: Executor = () =>
      ({
        data: {
          test: null,
        },
        errors: [
          {
            message: 'INVALID_CREDENTIALS',
            path: ['test'],
          } as unknown as GraphQLError,
        ],
      }) as ExecutionResult<any>;

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema,
          executor,
        },
      ],
    });

    const expectedResult: ExecutionResult<any> = {
      data: null,
      errors: [
        new GraphQLError('INVALID_CREDENTIALS', {
          path: ['test'],
        }),
      ],
    };

    const query = /* GraphQL */ `
      {
        test {
          field
        }
      }
    `;

    const result = await graphql({ schema: stitchedSchema, source: query });
    expect(result).toEqual(expectedResult);
  });
});

describe('executor errors are propagated', () => {
  test('when a microservice is down', async () => {
    const containerSchemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Container {
          id: ID!
          name: String
        }

        type Query {
          containerById(id: ID!): Container
        }
      `,
      resolvers: {
        Query: {
          containerById: () => ({ id: 'ContainerID', name: 'ContainerName' }),
        },
      },
    });

    const containerSchemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Container {
          id: ID!
        }

        type Query {
          rootContainer: Container
        }
      `,
      resolvers: {
        Query: {
          rootContainer: () => ({ id: 'ContainerID' }),
        },
      },
    });

    const rejectingExecutor: Executor = () => fakeRejectPromise(new Error('Service is down'));

    const schema = stitchSchemas({
      subschemas: [
        {
          schema: containerSchemaA,
          executor: rejectingExecutor,
          merge: {
            Container: {
              fieldName: 'containerById',
              args: ({ id }) => ({ id }),
              selectionSet: '{ id }',
            },
          },
        },
        {
          schema: containerSchemaB,
        },
      ],
    });

    const result = await graphql({
      schema,
      source: /* GraphQL */ `
        query {
          rootContainer {
            id
            name
          }
        }
      `,
    });
    expect(result.data).toEqual({
      rootContainer: {
        id: 'ContainerID',
        name: null,
      },
    });

    expect(result.errors).toMatchObject([
      {
        message: 'Service is down',
      },
    ]);
  });

  // Remote `User.email` throws while `name` succeeds. Stitching must not replace the
  // whole `user` with null — only `email` is null, and the original error is kept.
  it('keeps sibling fields when a remote field throws', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String
          email: String
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1', name: 'Ada' }),
        },
        User: {
          email: () => {
            throw new Error('email unavailable');
          },
        },
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [remote],
    });

    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          user(id: "1") {
            name
            email
          }
        }
      `,
    });

    expect(result.data).toEqual({
      user: {
        name: 'Ada',
        email: null,
      },
    });
    expect(result.errors?.[0]?.message).toContain('email unavailable');
  });

  // A remote can return both `organization` data and account errors. Stitching
  // used to wipe `organization` to null. The object must stay as the executor
  // returned it.
  it('keeps remote data when the remote also returns errors', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Organization {
          name: String
          accounts: [String]
        }
        type Query {
          organization: Organization
        }
      `,
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema,
          executor: (async () => ({
            data: {
              organization: {
                name: 'Acme',
                accounts: ['a'],
              },
            },
            errors: [
              new GraphQLError('Account not found', {
                path: ['organization', 'accounts', 0],
              }),
              new GraphQLError('Account not found', {
                path: ['organization', 'accounts', 1],
              }),
            ],
          })) as Executor,
        },
      ],
    });

    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          organization {
            name
            accounts
          }
        }
      `,
    });

    expect(result.data).toEqual({
      organization: {
        name: 'Acme',
        accounts: ['a'],
      },
    });
  });
});

describe('variable coercion request errors', () => {
  function pingSchema() {
    return stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping(n: Int!): String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
    });
  }

  async function executePing(variables: Record<string, unknown> | undefined) {
    const schema = pingSchema();
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($n: Int!) {
          ping(n: $n)
        }
      `),
      variables,
    });
    return result as ExecutionResult;
  }

  function expectRequestError(result: ExecutionResult) {
    expect('data' in result).toBe(false);
    expect(result.errors?.length).toBeGreaterThan(0);
    for (const error of result.errors ?? []) {
      expect(error.extensions?.http).toEqual({ status: 400 });
    }
  }

  test('invalid Int variable is a request error without data and HTTP 400', async () => {
    const result = await executePing({ n: 'bad' });
    expectRequestError(result);
    // Same GraphQL 17 wording on GraphQL 16 and 17.
    expect(result.errors?.[0]?.message).toBe(
      'Variable "$n" has invalid value: Int cannot represent non-integer value: "bad"',
    );
  });

  test('missing required variable is a request error without data and HTTP 400', async () => {
    const result = await executePing(undefined);
    expectRequestError(result);
    expect(result.errors?.[0]?.message).toBe(
      'Variable "$n" has invalid value: Expected a value of non-null type "Int!" to be provided.',
    );
  });

  test('unused invalid variable is not coerced on a direct executor call', async () => {
    const schema = pingSchema();
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($n: Int!, $unused: Int) {
          ping(n: $n)
        }
      `),
      variables: { n: 1, unused: 'bad' },
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ ping: 'pong' });
  });

  test('direct executor coerces a used variable once', async () => {
    let parses = 0;
    const Count = new GraphQLScalarType({
      name: 'Count',
      serialize: value => value,
      parseValue(value) {
        parses += 1;
        return value;
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              scalar Count
              type Query {
                ping(n: Count): String
              }
            `,
            resolvers: { Count, Query: { ping: () => 'pong' } },
          }),
        },
      ],
      resolvers: { Count },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($n: Count) {
          a: ping(n: $n)
          b: ping(n: $n)
        }
      `),
      variables: { n: 1 },
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ a: 'pong', b: 'pong' });
    // Gateway coerces $n once. The two aliases share one subgraph hop, which
    // coerces the forwarded value again.
    expect(parses).toBe(2);
  });

  test('context params without info do not skip coercion and still return HTTP 400', async () => {
    const schema = pingSchema();
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($n: Int!) {
          ping(n: $n)
        }
      `),
      variables: { n: 'bad' },
      context: { params: { variables: { n: 'bad' } } },
    })) as ExecutionResult;
    expectRequestError(result);
    expect(result.errors?.[0]?.message).toBe(
      'Variable "$n" has invalid value: Int cannot represent non-integer value: "bad"',
    );
  });

  test('invalid @oneOf input is a request error without data and HTTP 400', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              input Filter @oneOf {
                a: String
                b: Int
              }
              type Query {
                ping(f: Filter): String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        query ($f: Filter) {
          ping(f: $f)
        }
      `),
      variables: { f: { a: 'x', b: 1 } },
    })) as ExecutionResult;
    expectRequestError(result);
    expect(result.errors?.[0]?.message).toBe(
      'Variable "$f" has invalid value: Within OneOf Input Object type "Filter", exactly one field must be specified, and the value for that field must be non-null.',
    );
  });

  test('invalid mutation variable rejects before any root resolver runs', async () => {
    const order: string[] = [];
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                _empty: String
              }
              type Mutation {
                first: String
                second(n: Int!): String
              }
            `,
            resolvers: {
              Mutation: {
                first: () => {
                  order.push('first');
                  return 'ok';
                },
                second: () => {
                  order.push('second');
                  return 'ok';
                },
              },
            },
          }),
        },
      ],
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(/* GraphQL */ `
        mutation ($n: Int!) {
          first
          second(n: $n)
        }
      `),
      variables: { n: 'bad' },
    })) as ExecutionResult;
    expectRequestError(result);
    expect(order).toEqual([]);
    expect(result.errors?.[0]?.message).toMatch(/Variable "\$n" has invalid value/);
  });
});

describe('stitch 12 preserves subschema error identity', () => {
  const refuse = () => {
    throw new GraphQLError('Not authorized', { extensions: { code: 'FORBIDDEN' } });
  };

  const orders = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        order: Order!
      }
      type Order {
        id: ID!
        customer: Customer!
      }
      type Customer {
        id: ID!
      }
    `,
    resolvers: { Query: { order: () => ({ id: 'o1', customer: { id: 'c1' } }) } },
  });

  const customers = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        status: String!
        secret: String!
        customer: Customer!
        customersByIds(ids: [ID!]!): [Customer!]!
      }
      type Customer {
        id: ID!
        account: Account
        invoice: Account
      }
      type Account {
        id: ID!
        balance: Float
        owner: Owner
      }
      type Owner {
        id: ID!
        email: String!
      }
    `,
    resolvers: {
      Query: {
        status: () => 'ok',
        secret: refuse,
        customer: () => ({ id: 'c1' }),
        customersByIds: (_root, { ids }) => ids.map((id: string) => ({ id })),
      },
      Customer: { account: () => ({ id: 'a1' }), invoice: refuse },
      Account: { balance: refuse, owner: () => ({ id: 'w1' }) },
      Owner: { email: refuse },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      { schema: orders },
      {
        schema: customers,
        merge: {
          Customer: {
            selectionSet: '{ id }',
            fieldName: 'customersByIds',
            key: ({ id }) => id,
            argsFromKeys: ids => ({ ids }),
          },
        },
      },
    ],
  });

  async function expectForbidden(
    source: string,
    path: Array<string | number>,
    data: unknown,
  ): Promise<void> {
    const result = await graphql({ schema, source });
    expect(result.data).toEqual(data);
    assertSome(result.errors);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toBe('Not authorized');
    expect(result.errors[0]?.path).toEqual(path);
    expect(result.errors[0]?.extensions?.code).toBe('FORBIDDEN');
  }

  test('keeps a nested non-null field error after its parent object is nulled', async () => {
    await expectForbidden(
      '{ customer { id account { id owner { id email } } } }',
      ['customer', 'account', 'owner', 'email'],
      { customer: { id: 'c1', account: { id: 'a1', owner: null } } },
    );
  });

  test('keeps a merged nested nullable field error', async () => {
    await expectForbidden(
      '{ order { customer { account { id balance } } } }',
      ['order', 'customer', 'account', 'balance'],
      { order: { customer: { account: { id: 'a1', balance: null } } } },
    );
  });

  test('keeps the failing non-null root error when a sibling root is also non-null', async () => {
    await expectForbidden('{ status secret }', ['secret'], null);
  });

  test('keeps a merged nested object field error', async () => {
    await expectForbidden(
      '{ order { customer { invoice { id } } } }',
      ['order', 'customer', 'invoice'],
      { order: { customer: { invoice: null } } },
    );
  });
});

describe('errors of entity fetches keep their message, extensions and client path', () => {
  type Ref = { __typename: string; id: string };
  type Failure = 'none' | 'pathless' | 'nullData' | 'reject';

  /** `Type.field.id`, or `Type.id` for a whole entity. */
  let failing: string[] = [];
  let failure: Failure = 'none';
  let requests = 0;
  beforeEach(() => {
    failing = [];
    failure = 'none';
    requests = 0;
  });

  const user = (id: string): Ref => ({ __typename: 'User', id });
  const product = (id: string): Ref => ({ __typename: 'Product', id });
  const fail = (name: string) => new GraphQLError(name, { extensions: { code: 'FAILED' } });
  const field = (typeAndField: string, value: unknown) => (ref: Ref) => {
    if (failing.includes(`${typeAndField}.${ref.id}`)) {
      throw fail(`${typeAndField}.${ref.id}`);
    }
    return value;
  };
  const entity = (ref: Ref) => {
    const name = `${ref.__typename}.${ref.id}`;
    return failing.includes(name) ? fail(name) : ref;
  };
  const resolveType = { __resolveType: (ref: Ref) => ref.__typename };

  const catalog = makeExecutableSchema({
    typeDefs: federationToStitchingSDL(/* GraphQL */ `
      interface Node {
        id: ID!
      }
      type User implements Node @key(fields: "id") {
        id: ID!
      }
      type Product implements Node @key(fields: "id") {
        id: ID!
        owner: User
      }
      type Query {
        user: User
        users: [User]
        product: Product
        nodes: [Node]
      }
    `),
    resolvers: {
      Node: resolveType,
      _Entity: resolveType,
      Product: { owner: () => user('1') },
      Query: {
        user: () => user('1'),
        users: () => [user('1'), user('2')],
        product: () => product('1'),
        nodes: () => [user('2'), product('2')],
      },
    },
  });

  const scoreFields = /* GraphQL */ `
    type Badge {
      label: String
      code: String!
    }
    type Query {
      ping: String
    }
  `;
  const scoreResolvers = {
    User: {
      score: field('User.score', 10),
      strict: field('User.strict', 11),
      badge: ({ id }: Ref) => ({ id }),
      badges: (ref: Ref) => [{ id: `${ref.id}a` }, { id: `${ref.id}b` }],
    },
    Product: { rank: field('Product.rank', 20), score: field('Product.score', 'high') },
    Badge: { label: field('Badge.label', 'gold'), code: field('Badge.code', 'g') },
  };
  const userFields = 'id: ID! score: Int strict: Int! badge: Badge! badges: [Badge]';
  const productFields = 'id: ID! rank: Int score: String';

  const federated = makeExecutableSchema({
    typeDefs: federationToStitchingSDL(`
      type User @key(fields: "id") { ${userFields} }
      type Product @key(fields: "id") { ${productFields} }
      ${scoreFields}
    `),
    resolvers: {
      ...scoreResolvers,
      _Entity: resolveType,
      Query: {
        _entities: (_: unknown, args: { representations: Ref[] }) =>
          args.representations.map(entity),
      },
    },
  });
  const mergeFields = makeExecutableSchema({
    typeDefs: `
      type User { ${userFields} }
      type Product { ${productFields} }
      ${scoreFields}
      extend type Query {
        usersByIds(ids: [ID!]!): [User]!
        productsByIds(ids: [ID!]!): [Product]!
      }
    `,
    resolvers: {
      ...scoreResolvers,
      Query: {
        usersByIds: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => entity(user(id))),
        productsByIds: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => entity(product(id))),
      },
    },
  });

  function withFailures(schema: GraphQLSchema): { schema: GraphQLSchema; executor: Executor } {
    const executor = createDefaultExecutor(schema);
    return {
      schema,
      async executor(request) {
        requests++;
        if (failure === 'reject') {
          throw new Error('subgraph down');
        }
        if (failure === 'nullData') {
          return { data: null, errors: [fail('denied')] } as any;
        }
        const result = (await executor(request)) as ExecutionResult;
        if (failure === 'pathless' && result.errors) {
          return {
            ...result,
            errors: result.errors.map(
              ({ message, extensions }) => new GraphQLError(message, { extensions }),
            ),
          } as any;
        }
        return result;
      },
    };
  }

  const byIds = (fieldName: string) => ({
    selectionSet: '{ id }',
    fieldName,
    key: ({ id }: { id: string }) => id,
    argsFromKeys: (ids: readonly string[]) => ({ ids }),
  });
  const { stitchingDirectivesTransformer } = stitchingDirectives();
  const stitchWith = (scores: any) =>
    stitchSchemas({
      subschemaConfigTransforms: [stitchingDirectivesTransformer],
      subschemas: [{ schema: catalog, executor: createDefaultExecutor(catalog) }, scores],
    });
  const schemas = {
    _entities: stitchWith(withFailures(federated)),
    'merge fields': stitchWith({
      ...withFailures(mergeFields),
      merge: { User: byIds('usersByIds'), Product: byIds('productsByIds') },
    }),
  };

  async function run(
    schema: GraphQLSchema,
    source: string,
    direct: boolean,
    variables: Record<string, unknown> = {},
  ) {
    const document = parse(source);
    requests = 0;
    const result = (await (direct
      ? getBackboneExecutorBySchema(schema)({ document, variables, context: {} } as any)
      : execute({
          schema,
          document,
          variableValues: variables,
          contextValue: {},
        }))) as ExecutionResult;
    return {
      data: JSON.parse(JSON.stringify(result.data)),
      errors: (result.errors ?? [])
        .map(({ message, path, extensions }) => ({
          message,
          path: path?.join('.'),
          code: extensions?.code,
        }))
        .sort((a, b) => `${a.path}`.localeCompare(`${b.path}`)),
      requests,
    };
  }

  const failed = (message: string, ...paths: string[]) =>
    paths.map(path => ({ message, path, code: 'FAILED' }));

  type Case = {
    name: string;
    source: string;
    failing: string[];
    data: unknown;
    errors: ReturnType<typeof failed>;
  };
  const cases: Case[] = [
    {
      name: 'nullable field, merged fetch',
      source: '{ user { score } product { rank } }',
      failing: ['User.score.1'],
      data: { user: { score: null }, product: { rank: 20 } },
      errors: failed('User.score.1', 'user.score'),
    },
    {
      name: 'nullable field, single fetch',
      source: '{ user { score } }',
      failing: ['User.score.1'],
      data: { user: { score: null } },
      errors: failed('User.score.1', 'user.score'),
    },
    {
      name: 'non-null field, merged fetch',
      source: '{ user { strict } product { rank } }',
      failing: ['User.strict.1'],
      data: { user: null, product: { rank: 20 } },
      errors: failed('User.strict.1', 'user.strict'),
    },
    {
      name: 'non-null field, single fetch',
      source: '{ user { strict } }',
      failing: ['User.strict.1'],
      data: { user: null },
      errors: failed('User.strict.1', 'user.strict'),
    },
    {
      name: 'non-null field below a non-null object, merged fetch',
      source: '{ users { badge { code } } product { rank } }',
      failing: ['Badge.code.2'],
      data: { users: [{ badge: { code: 'g' } }, null], product: { rank: 20 } },
      errors: failed('Badge.code.2', 'users.1.badge.code'),
    },
    {
      name: 'non-null field below a non-null object, single fetch',
      source: '{ users { badge { code } } }',
      failing: ['Badge.code.2'],
      data: { users: [{ badge: { code: 'g' } }, null] },
      errors: failed('Badge.code.2', 'users.1.badge.code'),
    },
    {
      name: 'every member fails',
      source: '{ user { score } product { rank } }',
      failing: ['User.score.1', 'Product.rank.1'],
      data: { user: { score: null }, product: { rank: null } },
      errors: [
        ...failed('Product.rank.1', 'product.rank'),
        ...failed('User.score.1', 'user.score'),
      ],
    },
    {
      name: 'list of entities',
      source: '{ users { score } product { rank } }',
      failing: ['User.score.2'],
      data: { users: [{ score: 10 }, { score: null }], product: { rank: 20 } },
      errors: failed('User.score.2', 'users.1.score'),
    },
    {
      name: 'list inside an entity',
      source: '{ user { badges { label } } product { rank } }',
      failing: ['Badge.label.1b'],
      data: { user: { badges: [{ label: 'gold' }, { label: null }] }, product: { rank: 20 } },
      errors: failed('Badge.label.1b', 'user.badges.1.label'),
    },
    {
      name: 'one entity at several paths',
      source: '{ user { score } product { rank owner { score } } }',
      failing: ['User.score.1'],
      data: { user: { score: null }, product: { rank: 20, owner: { score: null } } },
      errors: failed('User.score.1', 'product.owner.score', 'user.score'),
    },
    {
      name: 'aliases',
      source: '{ me: user { points: score } item: product { rank } }',
      failing: ['User.score.1'],
      data: { me: { points: null }, item: { rank: 20 } },
      errors: failed('User.score.1', 'me.points'),
    },
    {
      name: 'abstract type',
      source: '{ nodes { ... on User { score } ... on Product { rank } } }',
      failing: ['Product.rank.2'],
      data: { nodes: [{ score: 10 }, { rank: null }] },
      errors: failed('Product.rank.2', 'nodes.1.rank'),
    },
    {
      name: 'whole entity',
      source: '{ user { score } product { rank } }',
      failing: ['User.1'],
      data: { user: { score: null }, product: { rank: 20 } },
      errors: failed('User.1', 'user.score'),
    },
  ];

  describe.each(Object.entries(schemas))('%s', (_, schema) => {
    describe.each([
      { route: 'execute', direct: false },
      { route: 'direct executor', direct: true },
    ])('$route', ({ direct }) => {
      // The direct executor merges fetches of `_entities` only.
      const merges = !direct || schema === schemas._entities;

      it.each(cases.filter(({ source }) => merges || !source.includes('rank')))(
        '$name',
        async ({ source, failing: names, data, errors }) => {
          const healthy = await run(schema, source, direct);
          expect(healthy.errors).toEqual([]);
          failing = names;
          const result = await run(schema, source, direct);
          expect(result.data).toEqual(data);
          expect(result.errors).toEqual(errors);
          expect(result.requests).toBe(healthy.requests);
        },
      );

      it('rejected request', async () => {
        failure = 'reject';
        const source = merges ? '{ user { score } product { rank } }' : '{ user { score } }';
        const result = await run(schema, source, direct);
        const paths = merges ? ['product.rank', 'user.score'] : ['user.score'];
        expect(result.data).toMatchObject({ user: { score: null } });
        expect(result.errors).toEqual(
          paths.map(path => ({ message: 'subgraph down', path, code: undefined })),
        );
      });
    });

    it('execute gives an error without a path to the null field it caused', async () => {
      failing = ['User.score.1'];
      failure = 'pathless';
      const source = '{ user { score } product { rank } }';
      const result = await run(schema, source, false);
      expect(result.data).toEqual({ user: { score: null }, product: { rank: 20 } });
      expect(result.errors).toEqual(failed('User.score.1', 'user.score'));
    });

    it('execute reports the error of a response without data', async () => {
      failure = 'nullData';
      const result = await run(schema, '{ user { score } product { rank } }', false);
      expect(result.data).toEqual({ user: { score: null }, product: { rank: null } });
      expect(result.errors.length).toBeGreaterThan(0);
      for (const error of result.errors) {
        expect(error).toMatchObject({ message: 'denied', code: 'FAILED' });
        expect(['user.score', 'product.rank']).toContain(error.path);
      }
    });
  });

  describe('fields that the client did not select', () => {
    const book = (id: string): Ref => ({ __typename: 'Book', id });
    const library = makeExecutableSchema({
      typeDefs: federationToStitchingSDL(/* GraphQL */ `
        type Book @key(fields: "isbn") {
          isbn: ID
          title: String
          weight: Int
          size: Size
          sequel: Book
        }
        type Size {
          height: Int
          depth: Int
          width: Int
        }
        type Query {
          book: Book
          books: [Book]
        }
      `),
      resolvers: {
        _Entity: resolveType,
        Query: {
          book: () => book('1'),
          books: () => [book('1'), book('2')],
          // Without an id, a book that is loaded again does not fail again.
          _entities: (_: unknown, args: { representations: Ref[] }) => args.representations,
        },
        Book: {
          isbn: (ref: Ref & { isbn?: string }) => ref.isbn ?? field('Book.isbn', `i${ref.id}`)(ref),
          title: field('Book.title', 'Dune'),
          weight: field('Book.weight', 5),
          size: (ref: Ref) => field('Book.size', { id: ref.id })(ref),
          sequel: () => book('2'),
        },
        Size: { height: field('Size.height', 1), depth: field('Size.depth', 2), width: () => 3 },
      },
    });
    const shop = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input BookKey {
          isbn: ID!
          weight: Int
          height: Int
          depth: Int
        }
        type Book {
          isbn: ID
          ean: ID
          stock: Int
          postage: Int
          shelf: Int
          drawer: Int
          note: String
        }
        type Query {
          booksByKeys(keys: [BookKey!]!): [Book]!
        }
      `,
      resolvers: {
        Query: { booksByKeys: (_: unknown, { keys }: { keys: unknown[] }) => keys },
        Book: {
          ean: (ref: { isbn: string }) =>
            field('Book.ean', `e-${ref.isbn}`)({ id: ref.isbn } as Ref),
          stock: () => 3,
          postage: ({ weight }: { weight?: number }) => weight,
          shelf: ({ height }: { height?: number }) => height,
          drawer: ({ depth }: { depth?: number }) => depth,
          note: () => null,
        },
      },
    });
    const prices = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          ean: ID
          price: Int
        }
        type Query {
          booksByEans(eans: [ID!]!): [Book]!
        }
      `,
      resolvers: {
        Query: {
          booksByEans: (_: unknown, { eans }: { eans: string[] }) => eans.map(ean => ({ ean })),
        },
        Book: { price: () => 9 },
      },
    });
    const books = stitchSchemas({
      subschemaConfigTransforms: [stitchingDirectivesTransformer],
      subschemas: [
        { schema: library, executor: createDefaultExecutor(library) },
        {
          ...withFailures(shop),
          merge: {
            Book: {
              selectionSet: '{ isbn }',
              fieldName: 'booksByKeys',
              key: ({ isbn, weight, size }: any) =>
                isbn == null ? null : { isbn, weight, height: size?.height, depth: size?.depth },
              argsFromKeys: (keys: readonly any[]) => ({ keys }),
              fields: {
                postage: { selectionSet: '{ weight }', computed: true },
                shelf: { selectionSet: '{ size { height } }', computed: true },
                drawer: { selectionSet: '{ size { depth } }', computed: true },
              },
            },
          },
        },
        {
          ...withFailures(prices),
          merge: {
            Book: {
              selectionSet: '{ ean }',
              fieldName: 'booksByEans',
              key: ({ ean }: any) => ean,
              argsFromKeys: (eans: readonly string[]) => ({ eans }),
            },
          },
        },
      ],
    });

    const hiddenCases: (Case & {
      schema: GraphQLSchema;
      variables?: Record<string, unknown>;
      directErrors?: Case['errors'];
    })[] = [
      {
        name: 'one entity with different selections',
        schema: schemas._entities,
        source: '{ user { score } users { badge { label } } }',
        failing: ['User.score.1'],
        data: {
          user: { score: null },
          users: [{ badge: { label: 'gold' } }, { badge: { label: 'gold' } }],
        },
        errors: failed('User.score.1', 'user.score'),
      },
      {
        name: 'a non-null field that empties the entity elsewhere',
        schema: schemas._entities,
        source: '{ user { score } users { strict } }',
        failing: ['User.strict.1'],
        data: { user: { score: null }, users: [null, { strict: 11 }] },
        errors: failed('User.strict.1', 'user.score', 'users.0.strict'),
      },
      {
        name: 'one entity with different selections, merge fields',
        schema: schemas['merge fields'],
        source: '{ user { score } users { badge { label } } }',
        failing: ['User.score.1'],
        data: {
          user: { score: null },
          users: [{ badge: { label: 'gold' } }, { badge: { label: 'gold' } }],
        },
        errors: failed('User.score.1', 'user.score'),
      },
      {
        name: 'a non-null field that empties the entity elsewhere, merge fields',
        schema: schemas['merge fields'],
        source: '{ user { score } users { strict } }',
        failing: ['User.strict.1'],
        data: { user: { score: null }, users: [null, { strict: 11 }] },
        errors: failed('User.strict.1', 'user.score', 'users.0.strict'),
      },
      {
        name: 'aliases of one field',
        schema: schemas._entities,
        source: '{ user { mine: score } users { theirs: score } }',
        failing: ['User.score.1'],
        data: { user: { mine: null }, users: [{ theirs: null }, { theirs: 10 }] },
        errors: failed('User.score.1', 'user.mine', 'users.0.theirs'),
      },
      {
        name: 'excluded field',
        schema: schemas._entities,
        source:
          'query ($no: Boolean!) { user { score @include(if: $no) badge { label } } users { score } }',
        variables: { no: false },
        failing: ['User.score.1'],
        data: { user: { badge: { label: 'gold' } }, users: [{ score: null }, { score: 10 }] },
        errors: failed('User.score.1', 'users.0.score'),
      },
      {
        name: 'type condition',
        schema: schemas._entities,
        source:
          '{ users { badge { label } } nodes { ... on User { score } ... on Product { rank } } }',
        failing: ['User.score.2'],
        data: {
          users: [{ badge: { label: 'gold' } }, { badge: { label: 'gold' } }],
          nodes: [{ score: null }, { rank: 20 }],
        },
        errors: failed('User.score.2', 'nodes.0.score'),
      },
      {
        name: 'error of a merge resolver without another error',
        schema: schemas['merge fields'],
        source: '{ nodes { ... on User { score } } product { score } }',
        failing: ['Product.score.1'],
        data: { nodes: [{ score: 10 }, {}], product: { score: null } },
        errors: failed('Product.score.1', 'product.score'),
      },
      {
        name: 'fetched object below two root fields',
        schema: schemas['merge fields'],
        source: '{ user { badge { label } } users { badge { label } } product { score } }',
        failing: ['Badge.label.1'],
        data: {
          user: { badge: { label: null } },
          users: [{ badge: { label: null } }, { badge: { label: 'gold' } }],
          product: { score: 'high' },
        },
        errors: failed('Badge.label.1', 'user.badge.label', 'users.0.badge.label'),
      },
      {
        name: 'key',
        schema: books,
        source: '{ book { title stock } }',
        failing: ['Book.isbn.1'],
        data: { book: { title: 'Dune', stock: null } },
        errors: failed('Book.isbn.1', 'book.stock'),
      },
      {
        name: 'key below an entity',
        schema: books,
        source: '{ book { sequel { stock } } }',
        failing: ['Book.isbn.2'],
        data: { book: { sequel: { stock: null } } },
        errors: failed('Book.isbn.2', 'book.sequel.stock'),
      },
      {
        name: 'key of a key',
        schema: books,
        source: '{ book { price } }',
        failing: ['Book.isbn.1'],
        data: { book: { price: null } },
        errors: failed('Book.isbn.1', 'book.price'),
      },
      {
        name: 'key from another subgraph',
        schema: books,
        source: '{ books { price } }',
        failing: ['Book.ean.i2'],
        data: { books: [{ price: 9 }, { price: null }] },
        errors: failed('Book.ean.i2', 'books.1.price'),
      },
      {
        name: 'key under an internal name',
        schema: books,
        source: '{ book { isbn: title stock } }',
        failing: ['Book.isbn.1'],
        data: { book: { isbn: 'Dune', stock: null } },
        errors: failed('Book.isbn.1', 'book.stock'),
      },
      {
        name: 'required field',
        schema: books,
        source: '{ book { stock postage } }',
        failing: ['Book.weight.1'],
        data: { book: { stock: 3, postage: null } },
        errors: failed('Book.weight.1', 'book.postage'),
      },
      {
        name: 'nested required field under the name of a scalar',
        schema: books,
        source: '{ book { size: title shelf } }',
        failing: ['Size.height.1'],
        data: { book: expect.objectContaining({ shelf: null }) },
        errors: failed('Size.height.1', 'book.shelf'),
      },
      {
        name: 'required field that is selected',
        schema: books,
        source: '{ book { postage weight } }',
        failing: ['Book.weight.1'],
        data: { book: { postage: null, weight: null } },
        errors: failed('Book.weight.1', 'book.weight'),
      },
      {
        name: 'required field that is selected with an alias',
        schema: books,
        source: '{ book { postage grams: weight } }',
        failing: ['Book.weight.1'],
        data: { book: { postage: null, grams: null } },
        errors: failed('Book.weight.1', 'book.grams'),
      },
      {
        name: 'required field that is selected elsewhere',
        schema: books,
        source: '{ book { postage } books { weight } }',
        failing: ['Book.weight.1'],
        data: { book: { postage: null }, books: [{ weight: null }, { weight: 5 }] },
        errors: failed('Book.weight.1', 'book.postage', 'books.0.weight'),
      },
      {
        name: 'required field of an excluded field',
        schema: books,
        source: 'query ($no: Boolean!) { book { title postage @include(if: $no) } }',
        variables: { no: false },
        failing: ['Book.weight.1'],
        data: { book: { title: 'Dune' } },
        errors: [],
      },
      {
        name: 'nested required field',
        schema: books,
        source: '{ book { shelf size { depth } } }',
        failing: ['Size.height.1'],
        data: { book: { shelf: null, size: { depth: 2 } } },
        errors: failed('Size.height.1', 'book.shelf'),
      },
      {
        name: 'object that another fetch filled in part',
        schema: books,
        source: '{ book { shelf drawer sequel { drawer size { width } } } }',
        failing: ['Book.size.2'],
        data: { book: { shelf: 1, drawer: 2, sequel: { drawer: 2, size: { width: null } } } },
        errors: failed('Book.size.2', 'book.sequel.size.width'),
        // `execute` cannot report an error on an object that is not null.
        directErrors: failed('Book.size.2', 'book.sequel.size'),
      },
    ];

    describe.each([
      { route: 'execute', direct: false },
      { route: 'direct executor', direct: true },
    ])('$route', ({ direct }) => {
      it.each(hiddenCases)(
        '$name',
        async ({ schema, source, variables, failing: names, data, errors, directErrors }) => {
          const healthy = await run(schema, source, direct, variables);
          expect(healthy.errors).toEqual([]);
          failing = names;
          const result = await run(schema, source, direct, variables);
          expect(result.data).toEqual(data);
          expect(result.errors).toEqual((direct && directErrors) || errors);
        },
      );
    });
  });
});
