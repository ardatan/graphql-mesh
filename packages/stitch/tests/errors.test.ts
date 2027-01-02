import { buildSchema, graphql, GraphQLError, GraphQLScalarType, parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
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
