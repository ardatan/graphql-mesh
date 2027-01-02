import {
  buildSchema,
  execute,
  graphql,
  GraphQLError,
  GraphQLScalarType,
  parse,
  print,
  type GraphQLSchema,
} from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import type { Transform } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import { assertSome, type ExecutionResult, type Executor } from '@graphql-tools/utils';
import { fakeRejectPromise } from '@whatwg-node/promise-helpers';
import { mergeSelectionRootResponseNames } from '../src/backbone/execute/entityReuse.js';
import { locateRootFieldErrors } from '../src/backbone/execute/errors.js';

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

  test('keeps a sibling field error when a nested key alias matches its name', () => {
    const document = parse('{ user { name fail organization { id } } }');
    const operation = document.definitions[0];
    if (operation.kind !== 'OperationDefinition') {
      throw new Error('expected operation');
    }
    const field = operation.selectionSet.selections[0];
    if (field.kind !== 'Field') {
      throw new Error('expected field');
    }
    const errors = locateRootFieldErrors(
      [new GraphQLError('user failed', { path: ['user'] })],
      'user',
      field,
      mergeSelectionRootResponseNames('{ organization { name: id } }'),
      [{ key: 'name' }, { key: 'fail' }, { key: 'organization' }],
    );
    expect(errors.map(error => error.path)).toEqual([
      ['user', 'name'],
      ['user', 'fail'],
    ]);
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
    Product: { rank: field('Product.rank', 20) },
    Badge: { label: field('Badge.label', 'gold'), code: field('Badge.code', 'g') },
  };
  const userFields = 'id: ID! score: Int strict: Int! badge: Badge! badges: [Badge]';
  const productFields = 'id: ID! rank: Int';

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

  async function run(schema: GraphQLSchema, source: string, direct: boolean) {
    const document = parse(source);
    requests = 0;
    const result = (await (direct
      ? getBackboneExecutorBySchema(schema)({ document, variables: {}, context: {} } as any)
      : execute({ schema, document, contextValue: {} }))) as ExecutionResult;
    return {
      data: JSON.parse(JSON.stringify(result.data)),
      errors: (result.errors ?? [])
        .map(({ message, path, extensions }) => ({
          message,
          path: path?.join('.'),
          code: extensions?.['code'],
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

    it.each([
      '{ user { hidden: score @include(if: false) score } product { rank } }',
      '{ user { score hidden: score @include(if: false) } product { rank } }',
    ])('execute keeps a pathless error on the field that ran (%s)', async source => {
      failing = ['User.score.1'];
      failure = 'pathless';
      const result = await run(schema, source, false);
      expect(result.data).toEqual({ user: { score: null }, product: { rank: 20 } });
      expect(result.errors).toEqual(failed('User.score.1', 'user.score'));
    });

    it.each(['{ user { id: score } }', '{ user { __typename: score } }'])(
      'execute keeps a pathless error on the client alias (%s)',
      async source => {
        failing = ['User.score.1'];
        failure = 'pathless';
        const result = await run(schema, source, false);
        const alias = source.includes('__typename') ? '__typename' : 'id';
        expect(result.data).toEqual({ user: { [alias]: null } });
        expect(result.errors).toEqual(failed('User.score.1', `user.${alias}`));
      },
    );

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
});

describe('merge failure routing', () => {
  it('reports an empty AggregateError instead of dropping it', async () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
        }
        type Query {
          user: User
        }
      `,
      resolvers: { Query: { user: () => ({ id: '1' }) } },
    });
    const notes = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          note: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: { Query: { userById: () => ({ id: '1', note: 'ok' }) } },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: catalog, executor: createDefaultExecutor(catalog) },
        {
          schema: notes,
          executor: createDefaultExecutor(notes),
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userById',
              args: ({ id }: { id: string }) => ({ id }),
              resolve: () => {
                throw new AggregateError([], 'down');
              },
            },
          },
        },
      ],
    });
    const result = await execute({
      schema,
      document: parse('{ user { note } }'),
    });
    expect(result.data).toEqual({ user: { note: null } });
    expect(result.errors?.map(error => error.message)).toEqual(['down']);
  });

  it('keeps a shared pathless error on each concurrent execution', async () => {
    const shared = new GraphQLError('note failed');
    let releaseProduct: (() => void) | undefined;
    const productGate = new Promise<void>(resolve => {
      releaseProduct = resolve;
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
        }
        type Product {
          id: ID!
        }
        type Query {
          user: User
          product: Product
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1' }),
          product: () => ({ id: '1' }),
        },
      },
    });
    const details = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          note: String
        }
        type Product {
          id: ID!
          rank: Int
        }
        type Query {
          userById(id: ID!): User
          productById(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          userById: () => ({ id: '1', note: null }),
          productById: () => ({ id: '1', rank: 20 }),
        },
      },
    });
    const executor = createDefaultExecutor(details);
    const schema = stitchSchemas({
      subschemas: [
        { schema: catalog, executor: createDefaultExecutor(catalog) },
        {
          schema: details,
          executor: async request => {
            const result = (await executor(request)) as ExecutionResult;
            const source = print(request.document);
            if (source.includes('userById')) {
              return { data: { userById: { id: '1', note: null } }, errors: [shared] };
            }
            if (source.includes('productById')) {
              await productGate;
            }
            return result;
          },
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userById',
              args: ({ id }: { id: string }) => ({ id }),
            },
            Product: {
              selectionSet: '{ id }',
              fieldName: 'productById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
    });
    const first = execute({
      schema,
      document: parse('{ user { note } product { rank } }'),
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    const second = await execute({
      schema,
      document: parse('{ other: user { note } }'),
    });
    releaseProduct!();
    const firstResult = await first;
    expect(second.errors?.map(error => error.path)).toEqual([['other', 'note']]);
    expect(firstResult.data).toEqual({ user: { note: null }, product: { rank: 20 } });
    expect(
      firstResult.errors?.map(error => ({ message: error.message, path: error.path })),
    ).toEqual([{ message: 'note failed', path: ['user', 'note'] }]);
  });
});

describe('transform error paths keep the failing field', () => {
  const refuse = () => {
    throw new GraphQLError('Not authorized', { extensions: { code: 'FORBIDDEN' } });
  };

  const shop = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        store: Store!
        feed: [Entry]
        item: Item
      }
      type Store {
        name: String
        orders: [Order!]!
      }
      type Order {
        id: ID!
      }
      type Entry {
        id: ID!
        product: Product
      }
      type Product {
        id: ID!
        reviews: [Review!]!
      }
      type Review {
        id: ID!
      }
      type Item {
        id: ID!
        title: String
        notes: Notes
      }
      type Notes {
        id: ID!
        secret: String!
      }
    `,
    resolvers: {
      Query: {
        store: () => ({ name: 's1' }),
        feed: () => [{ id: 'e1', product: { id: 'p1' } }],
        item: () => ({ id: '1', title: 'Title', notes: { id: 'n1' } }),
      },
      Store: { orders: refuse },
      Product: { reviews: refuse },
      Notes: { secret: refuse },
    },
  });

  const noopTransform: Transform = { transformRequest: request => request };

  function schemaWith(transforms: Transform[] = [noopTransform]) {
    return stitchSchemas({ subschemas: [{ schema: shop, transforms }] });
  }

  async function expectForbidden(
    schema: ReturnType<typeof stitchSchemas>,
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

  test.each([
    ['without transforms', [] as Transform[]],
    ['with a request transform', [noopTransform]],
  ])('reports Store.orders at store.orders %s', async (_label, transforms) => {
    await expectForbidden(
      schemaWith(transforms),
      '{ store { name orders { id } } }',
      ['store', 'orders'],
      null,
    );
  });

  test.each([
    ['without transforms', [] as Transform[]],
    ['with a request transform', [noopTransform]],
  ])('reports Product.reviews at feed.0.product.reviews %s', async (_label, transforms) => {
    await expectForbidden(
      schemaWith(transforms),
      '{ feed { id product { id reviews { id } } } }',
      ['feed', 0, 'product', 'reviews'],
      { feed: [{ id: 'e1', product: null }] },
    );
  });

  test('keeps client aliases on a transform error path', async () => {
    await expectForbidden(
      schemaWith(),
      '{ shop: store { name purchases: orders { id } } }',
      ['shop', 'purchases'],
      null,
    );
  });

  test('keeps a remapped client alias on a transform error path', async () => {
    const schema = stitchSchemas({
      subschemas: [{ schema: shop, transforms: [noopTransform] }],
      typeDefs: /* GraphQL */ `
        extend type Item {
          idHint: String
        }
      `,
      resolvers: {
        Item: {
          idHint: {
            selectionSet: '{ id }',
            resolve: () => 'hint',
          },
        },
      },
    });
    await expectForbidden(
      schema,
      '{ item { title id: notes { id secret } } }',
      ['item', 'id', 'secret'],
      { item: { title: 'Title', id: null } },
    );
  });
});
