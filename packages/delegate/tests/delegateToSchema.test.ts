import {
  buildSchema,
  execute,
  graphql,
  OperationTypeNode,
  parse,
  print,
  validate,
  type GraphQLSchema,
} from 'graphql';
import _ from 'lodash';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '@graphql-tools/stitch';
import { asArray, isAsyncIterable, mergeDeep, type ExecutionResult } from '@graphql-tools/utils';
import { FilterRootFields, RenameRootFields, wrapSchema } from '@graphql-tools/wrap';
import { createDefaultExecutor, delegateToSchema } from '../src/delegateToSchema.js';
import { Subschema, type DelegationContext } from '../src/index.js';

function assertSome<T>(input: T): asserts input is Exclude<T, null | undefined> {
  if (input == null) {
    throw new Error('Value should be neither null nor undefined.');
  }
}

describe('delegateToSchema', () => {
  test('should work', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          test(input: String): String
        }
      `,
      resolvers: {
        Query: {
          test: (_root, args) => args.input,
        },
      },
    });

    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          delegateToSchema(input: String): String
        }
      `,
      resolvers: {
        Query: {
          delegateToSchema: (_root, args, context, info) =>
            delegateToSchema({
              schema: innerSchema,
              operation: 'query' as OperationTypeNode,
              fieldName: 'test',
              args,
              context,
              info,
            }),
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        query {
          delegateToSchema(input: "test")
        }
      `,
    });

    assertSome(result.data);
    expect(result.data['delegateToSchema']).toEqual('test');
  });

  test('should serialize enum arguments when the delegated field is filtered from the transformed schema', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum CustodianEnum {
          so
        }
        input CustodianAccountID {
          id: ID!
          custodian: CustodianEnum!
        }
        type CustodianAccount {
          id: ID!
          custodian: CustodianEnum!
        }
        type Query {
          custodianAccounts(ids: [CustodianAccountID!]!): [CustodianAccount!]!
        }
      `,
      resolvers: {
        Query: {
          custodianAccounts: (_root, { ids }) => ids,
        },
      },
    });
    const subschema = new Subschema({
      schema: innerSchema,
      transforms: [
        new FilterRootFields((_operation, fieldName) => fieldName !== 'custodianAccounts'),
      ],
    });
    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum CustodianEnum {
          so
        }
        type CustodianAccount {
          id: ID!
          custodian: CustodianEnum!
        }
        type Query {
          account: CustodianAccount
        }
      `,
      resolvers: {
        Query: {
          account: async (_root, _args, context, info) => {
            const accounts = await delegateToSchema({
              schema: subschema,
              operation: OperationTypeNode.QUERY,
              fieldName: 'custodianAccounts',
              args: { ids: [{ id: '123', custodian: 'so' }] },
              context,
              info,
              validateRequest: true,
            });
            return accounts[0];
          },
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: '{ account { id custodian } }',
    });

    expect(result).toEqual({
      data: { account: { id: '123', custodian: 'so' } },
    });
  });

  test.each([
    {
      name: 'the transformed mutation root is absent',
      queryFields: 'status: Boolean',
      mutationFields: '',
    },
    {
      name: 'the query root has a field with the same name',
      queryFields: 'createThing: Boolean',
      mutationFields: 'keepMutationRoot: Boolean',
    },
  ])('should recover argument types when $name', async ({ queryFields, mutationFields }) => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
          enum Color {
            RED
            GREEN
          }
          input CreateThingInput {
            color: Color!
          }
          type Thing {
            id: ID!
          }
          type Query {
            ${queryFields}
          }
          type Mutation {
            createThing(input: CreateThingInput!): Thing
            ${mutationFields}
          }
        `,
      resolvers: {
        Mutation: {
          createThing: () => ({ id: '1' }),
        },
      },
    });
    const subschema = new Subschema({
      schema: innerSchema,
      transforms: [
        new FilterRootFields(
          (operation, fieldName) => `${operation}.${fieldName}` !== 'Mutation.createThing',
        ),
      ],
    });
    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
        }
        input CreateThingInput {
          color: Color!
        }
        type Thing {
          id: ID!
        }
        type Query {
          _: Boolean
        }
        type Mutation {
          createThing(input: CreateThingInput!): Thing
        }
      `,
      resolvers: {
        Mutation: {
          createThing: (_root, args, context, info) =>
            delegateToSchema({
              schema: subschema,
              operation: OperationTypeNode.MUTATION,
              fieldName: 'createThing',
              args,
              context,
              info,
              validateRequest: true,
            }),
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        mutation ($input: CreateThingInput!) {
          createThing(input: $input) {
            id
          }
        }
      `,
      variableValues: { input: { color: 'RED' } },
    });

    expect(result).toEqual({ data: { createThing: { id: '1' } } });

    const inlineResult = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        mutation {
          createThing(input: { color: RED }) {
            id
          }
        }
      `,
    });

    expect(inlineResult).toEqual({ data: { createThing: { id: '1' } } });
  });

  test('should serialize enum arguments when delegating to a renamed mutation field', async () => {
    const delegatedDocuments: string[] = [];
    const delegatedVariableValues: Array<Record<string, any>> = [];
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
          BLUE
        }
        input CreateThingInput {
          name: String!
          color: Color!
        }
        type Thing {
          id: ID!
        }
        type Query {
          thing: Thing
        }
        type Mutation {
          createThing(input: CreateThingInput!): Thing
        }
      `,
    });
    // the gateway delegates using the encapsulated field name; only the transformed
    // schema contains that name (the original subschema schema does not)
    const subschema = new Subschema({
      schema: innerSchema,
      transforms: [
        new RenameRootFields((_operation, fieldName) =>
          fieldName === 'createThing' ? '_encapsulated_createThing' : fieldName,
        ),
      ],
      // @ts-expect-error typescript scares me sometimes
      executor: request => {
        delegatedDocuments.push(print(request.document));
        delegatedVariableValues.push(request.variables ?? {});
        return { data: { _encapsulated_createThing: { id: '1' } } };
      },
    });
    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Color {
          RED
          GREEN
          BLUE
        }
        input CreateThingInput {
          name: String!
          color: Color!
        }
        type Thing {
          id: ID!
        }
        type Query {
          _: Boolean
        }
        type Mutation {
          createThing(input: CreateThingInput!): Thing
        }
      `,
      resolvers: {
        Mutation: {
          createThing: (_root, args, context, info) =>
            delegateToSchema({
              schema: subschema,
              operation: OperationTypeNode.MUTATION,
              fieldName: '_encapsulated_createThing',
              args,
              context,
              info,
            }),
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        mutation ($input: CreateThingInput!) {
          createThing(input: $input) {
            id
          }
        }
      `,
      variableValues: { input: { name: 'x', color: 'RED' } },
    });

    expect(result).toEqual({ data: { createThing: { id: '1' } } });

    const inlineResult = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        mutation {
          createThing(input: { name: "x", color: RED }) {
            id
          }
        }
      `,
    });

    expect(inlineResult).toEqual({ data: { createThing: { id: '1' } } });
    // the documents must be valid against the subgraph they are sent to, a quoted
    // `color: "RED"` fails with 'Enum "Color" cannot represent non-enum value'
    expect(delegatedDocuments).toHaveLength(2);
    for (const delegated of delegatedDocuments) {
      expect(validate(innerSchema, parse(delegated))).toEqual([]);
    }
    // Variables path: assert the outgoing payload carries the valid enum value
    // (document validation alone does not cover variable payloads). The
    // encapsulated field may rename the variable (e.g. `__encapsulated_…_input`).
    const firstVars = delegatedVariableValues[0] ?? {};
    const inputPayload = Object.values(firstVars).find(
      v => v != null && typeof v === 'object' && 'color' in (v as object),
    );
    expect(inputPayload).toMatchObject({ name: 'x', color: 'RED' });
  });

  test('should work even where there are default fields', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          test(input: String = "subgraph-default"): String
        }
      `,
      resolvers: {
        Query: {
          test: (_root, args) => args.input,
        },
      },
    });

    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          delegateToSchema(input: String = "test"): String
        }
      `,
      resolvers: {
        Query: {
          delegateToSchema: (_root, args, context, info) =>
            delegateToSchema({
              schema: innerSchema,
              operation: 'query' as OperationTypeNode,
              fieldName: 'test',
              args,
              context,
              info,
            }),
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        query {
          delegateToSchema
        }
      `,
    });

    assertSome(result.data);
    expect(result.data['delegateToSchema']).toEqual('test');
  });

  test('should work even when there are variables', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          test(input: String): String
        }
      `,
      resolvers: {
        Query: {
          test: (_root, args) => args.input,
        },
      },
    });

    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          delegateToSchema(input: String): String
        }
      `,
      resolvers: {
        Query: {
          delegateToSchema: (_root, args, context, info) =>
            delegateToSchema({
              schema: innerSchema,
              operation: 'query' as OperationTypeNode,
              fieldName: 'test',
              args,
              context,
              info,
            }),
        },
      },
    });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        query ($input: String) {
          delegateToSchema(input: $input)
        }
      `,
      variableValues: {
        input: 'test',
      },
    });

    assertSome(result.data);
    expect(result.data['delegateToSchema']).toEqual('test');
  });
  test('should work even when there are variables for nested fields', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input TestInput {
          strings: [String]
        }
        type Test {
          strings: [String]
        }
        type Query {
          test(input: TestInput): Test
        }
      `,
      resolvers: {
        Query: {
          test: (_root, args) => args.input,
        },
      },
    });

    const outerSchema = wrapSchema({ schema: innerSchema });

    const result = await graphql({
      schema: outerSchema,
      source: /* GraphQL */ `
        query test($strings: [String]) {
          test(input: { strings: $strings }) {
            strings
          }
        }
      `,
      variableValues: {
        strings: ['foo', 'bar'],
      },
    });

    assertSome(result.data);
    expect(result.data).toEqual({
      test: {
        strings: ['foo', 'bar'],
      },
    });
  });
  test('should work variables in directives', async () => {
    const sourceSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(input: UsersInput!): [User!]!
        }

        type User {
          name: String!
          age: Int!
        }

        input UsersInput {
          limit: Int
        }
      `,
      resolvers: {
        Query: {
          users: () => {
            return [
              { name: 'ABC', age: 10 },
              { name: 'DEF', age: 20 },
            ];
          },
        },
      },
    });
    const stitchedSchema = stitchSchemas({ subschemas: [sourceSchema] });

    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        query ($input: UsersInput!, $skip_age: Boolean!) {
          users(input: $input) {
            name
            age @skip(if: $skip_age)
          }
        }
      `,
      variableValues: { input: { limit: 5 }, skip_age: true },
    });

    expect(result).toEqual({
      data: { users: [{ name: 'ABC' }, { name: 'DEF' }] },
    });
  });

  // https://github.com/ardatan/graphql-mesh/issues/9902
  describe('skip/include sibling field selections (#9902)', () => {
    const sdl = /* GraphQL */ `
      type O1 {
        f0: String
        other: String
      }
      type Query {
        q0: O1
      }
    `;

    function makeInner(): GraphQLSchema {
      const real = buildSchema(sdl);
      real.getQueryType()!.getFields().q0.resolve = () => ({ id: 'parent' });
      (real.getType('O1') as any).getFields().f0.resolve = (src: any) => 'value-from-' + src.id;
      (real.getType('O1') as any).getFields().other.resolve = () => 'other';
      return real;
    }

    function makeOuter(inner: GraphQLSchema) {
      const exec = createDefaultExecutor(inner);
      return makeExecutableSchema({
        typeDefs: sdl,
        resolvers: {
          Query: {
            q0: (_root: any, _args: any, context: any, info: any) =>
              delegateToSchema({
                schema: {
                  schema: inner,
                  executor: exec,
                },
                operation: 'query' as OperationTypeNode,
                fieldName: 'q0',
                context,
                info,
              }),
          },
        },
      });
    }

    it.each([
      '{ q0 { f0 @skip(if: true) f0 } }',
      '{ q0 { f0 @include(if: false) other } q0 { f0 } }',
      'query ($s: Boolean!) { q0 { f0 @skip(if: $s) f0 } }',
    ])('%s matches direct schema execution', async query => {
      const inner = makeInner();
      const outer = makeOuter(inner);
      const variableValues = { s: true };
      const document = parse(query);
      const delegated = await execute({ schema: outer, document, variableValues });
      const direct = await execute({ schema: inner, document, variableValues });
      expect(delegated).toEqual(direct);
    });
  });

  describe('variable default values in conditional directives', () => {
    const getDataTypeDefs = /* GraphQL */ `
      type Query {
        getData(flag: Boolean): Result
      }

      type Result {
        main: String!
        extra: String
      }
    `;

    const getDataResolvers = {
      Query: {
        getData: () => ({
          main: 'mainValue',
          extra: 'extraValue',
        }),
      },
    };

    function makeValidatingDelegationSchema() {
      const innerSchema = makeExecutableSchema({
        typeDefs: getDataTypeDefs,
        resolvers: getDataResolvers,
      });

      const outerSchema = makeExecutableSchema({
        typeDefs: getDataTypeDefs,
        resolvers: {
          Query: {
            getData: (_root: any, args: any, context: any, info: any) =>
              delegateToSchema({
                schema: innerSchema,
                operation: 'query' as OperationTypeNode,
                fieldName: 'getData',
                args,
                context,
                info,
                validateRequest: true,
              }),
          },
        },
      });

      return outerSchema;
    }

    test('should preserve variable default values in @include when delegating with validation', async () => {
      const outerSchema = makeValidatingDelegationSchema();

      // $flag: Boolean = false is valid in @include(if: Boolean!) because
      // the default value guarantees non-null per the GraphQL spec.
      // The delegate must preserve the default value when building the
      // subgraph query, otherwise the subgraph sees $flag: Boolean in a
      // Boolean! position and rejects the VariablesInAllowedPosition rule.
      const result = await graphql({
        schema: outerSchema,
        source: /* GraphQL */ `
          query ($flag: Boolean = false) {
            getData(flag: $flag) {
              main
              extra @include(if: $flag)
            }
          }
        `,
      });

      expect(result.errors).toBeUndefined();
      assertSome(result.data);
      expect(result.data['getData']).toEqual({
        main: 'mainValue',
      });
    });

    test('should preserve variable default values in @skip when delegating with validation', async () => {
      const outerSchema = makeValidatingDelegationSchema();

      const result = await graphql({
        schema: outerSchema,
        source: /* GraphQL */ `
          query ($flag: Boolean = true) {
            getData(flag: $flag) {
              main
              extra @skip(if: $flag)
            }
          }
        `,
      });

      expect(result.errors).toBeUndefined();
      assertSome(result.data);
      expect(result.data['getData']).toEqual({
        main: 'mainValue',
      });
    });

    test('should preserve variable default when caller provides explicit value', async () => {
      const outerSchema = makeValidatingDelegationSchema();

      // When the caller explicitly provides a value, the query should still
      // pass validation because the default in the definition guarantees non-null.
      const result = await graphql({
        schema: outerSchema,
        source: /* GraphQL */ `
          query ($flag: Boolean = false) {
            getData(flag: $flag) {
              main
              extra @include(if: $flag)
            }
          }
        `,
        variableValues: { flag: true },
      });

      expect(result.errors).toBeUndefined();
      assertSome(result.data);
      expect(result.data['getData']).toEqual({
        main: 'mainValue',
        extra: 'extraValue',
      });
    });

    test('should reject nullable Boolean without default in @include position', async () => {
      const sourceSchema = makeExecutableSchema({
        typeDefs: getDataTypeDefs,
        resolvers: getDataResolvers,
      });
      const stitchedSchema = stitchSchemas({ subschemas: [sourceSchema] });

      // $flag: Boolean (no default) is NOT valid in @include(if: Boolean!)
      // because the variable could be null at runtime.
      const result = await graphql({
        schema: stitchedSchema,
        source: /* GraphQL */ `
          query ($flag: Boolean) {
            getData(flag: $flag) {
              main
              extra @include(if: $flag)
            }
          }
        `,
      });

      expect(result.errors).toBeDefined();
      expect(result.errors!.length).toBeGreaterThan(0);
      expect(result.errors![0]!.message).toMatch(
        /Variable "\$flag" of type "Boolean" used in position expecting type "Boolean!"/,
      );
    });
  });
  test('should work with @stream', async () => {
    const innerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @stream on FIELD
        type Query {
          test: [String]
        }
      `,
      resolvers: {
        Query: {
          test: async function* () {
            yield 'foo';
            yield 'bar';
            yield 'baz';
          },
        },
      },
    });
    const outerSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          test: [String]
        }
      `,
      resolvers: {
        Query: {
          test: (_root, _args, context, info) =>
            delegateToSchema({
              schema: innerSchema,
              operation: 'query' as OperationTypeNode,
              fieldName: 'test',
              args: {},
              context,
              info,
            }),
        },
      },
    });
    const res = await normalizedExecutor({
      schema: outerSchema,
      document: parse(/* GraphQL */ `
        query {
          test @stream
        }
      `),
    });
    if (!isAsyncIterable(res)) {
      throw new Error('Expected result to be an AsyncIterable');
    }
    const values = [];
    for await (const value of res) {
      values.push(value);
    }
    expect(values).toEqual([
      {
        data: {
          test: [],
        },
        hasNext: true,
      },
      {
        hasNext: true,
        incremental: [
          {
            items: ['foo'],
            path: ['test', 0],
          },
        ],
      },
      {
        hasNext: true,
        incremental: [
          {
            items: ['bar'],
            path: ['test', 1],
          },
        ],
      },
      {
        hasNext: true,
        incremental: [
          {
            items: ['baz'],
            path: ['test', 2],
          },
        ],
      },
      // graphql 17 / streamListIterable omit the trailing null sentinel that
      // graphql 16 emitted at path [test, 3] after the last list item.
      {
        hasNext: false,
      },
    ]);
    const result = mergeIncrementalResults(values);
    expect(result).toEqual({ data: { test: ['foo', 'bar', 'baz'] } });
  });

  describe('non-SubschemaConfig delegation (plain GraphQLSchema)', () => {
    test('args are available in delegationContext for transforms', async () => {
      let capturedArgs: Record<string, any> | undefined;

      const subschema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            user(id: ID!): User
          }
          type User {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: {
            user: (_root: any, { id }: { id: string }) => ({
              id,
              name: `User ${id}`,
            }),
          },
        },
      });

      const captureArgsTransform = {
        transformResult: (result: ExecutionResult, delegationContext: DelegationContext) => {
          capturedArgs = delegationContext.args;
          return result;
        },
      };

      const gatewaySchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            user(id: ID!): User
          }
          type User {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: {
            user: (_parent: any, _args: any, context: any, info: any) =>
              delegateToSchema({
                schema: subschema, // plain GraphQLSchema → non-SubschemaConfig branch
                context,
                info,
                args: { id: '42' }, // override the arg so subschema sees '42'
                transforms: [captureArgsTransform],
              }),
          },
        },
      });

      const result = await graphql({
        schema: gatewaySchema,
        source: /* GraphQL */ `
          {
            user(id: "1") {
              id
              name
            }
          }
        `,
      });

      expect(result.errors).toBeUndefined();
      // The subschema receives id='42' (from the overridden args), not '1'.
      expect(result.data?.['user']).toEqual({ id: '42', name: 'User 42' });
      // Before the fix, args was not propagated to delegationContext in the
      // non-SubschemaConfig branch, so delegationContext.args would be undefined.
      expect(capturedArgs).toEqual({ id: '42' });
    });
  });
});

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
