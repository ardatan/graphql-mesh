import { setTimeout } from 'timers/promises';
import {
  buildSchema,
  GraphQLList,
  Kind,
  OperationTypeNode,
  parse,
  printSchema,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';
import _ from 'lodash';
import { batchDelegateToSchema } from '@graphql-tools/batch-delegate';
import type { SubschemaConfig } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import {
  asArray,
  isAsyncIterable,
  mergeDeep,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import {
  HoistField,
  MapLeafValues,
  PruneSchema,
  RenameObjectFields,
  RenameRootFields,
  RenameRootTypes,
  RenameTypes,
  TransformCompositeFields,
  TransformQuery,
  WrapFields,
} from '@graphql-tools/wrap';
import { stitchSchemas } from '../../src/index.js';

function mergeIncrementalResults(values: ExecutionResult[]) {
  const result: ExecutionResult = {};
  for (const value of values) {
    if (value.data) {
      result.data = result.data ? mergeDeep([result.data, value.data]) : value.data;
    }
    if (value.errors) {
      result.errors = [...(result.errors ?? []), ...value.errors];
    }
    if (value.incremental) {
      for (const incremental of value.incremental) {
        if (incremental.path) {
          result.data = result.data || {};
          if (incremental.items != null) {
            const items = asArray(incremental.items);
            const path = incremental.path;
            const last = path[path.length - 1];
            if (typeof last === 'number') {
              const parentPath = path.slice(0, -1);
              items.forEach((item, offset) => {
                _.set(result.data, [...parentPath, last + offset], item);
              });
            } else if (!path.length) {
              result.data = mergeDeep([result.data, items]);
            } else {
              _.set(result.data, path, items);
            }
          } else if (incremental.data != null) {
            if (!incremental.path.length) {
              result.data = mergeDeep([result.data, incremental.data]);
            } else {
              const existingData = _.get(result.data, incremental.path);
              if (!existingData) {
                _.set(result.data, incremental.path, incremental.data);
              } else {
                _.set(result.data, incremental.path, mergeDeep([existingData, incremental.data]));
              }
            }
          }
        }
        if (incremental.errors) {
          result.errors = [...(result.errors ?? []), ...incremental.errors];
        }
      }
    }
  }
  return result;
}

/** Collect incremental results; call `afterFirst` once the initial payload arrives. */
async function collectAll(
  result: unknown,
  afterFirst?: () => void,
): Promise<{ values: ExecutionResult[] }> {
  const values: ExecutionResult[] = [];
  if (!isAsyncIterable(result)) {
    values.push(result as ExecutionResult);
    afterFirst?.();
    return { values };
  }
  let released = false;
  const releaseOnce = () => {
    if (!released) {
      released = true;
      afterFirst?.();
    }
  };
  try {
    for await (const value of result) {
      values.push(value as ExecutionResult);
      releaseOnce();
    }
  } finally {
    releaseOnce();
  }
  return { values };
}

function createHoldGate() {
  const { promise: hold, resolve } = Promise.withResolvers<void>();
  return { hold, release: () => resolve() };
}

function baseSomethingSchema(options?: {
  hold?: Promise<void>;
  boom?: boolean;
  mapValue?: (v: string) => string;
}) {
  const hold = options?.hold ?? Promise.resolve();
  return makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Something {
        fastField: String!
        slowField: String
        nested: Nested
      }
      type Nested {
        name: String
        slowName: String
      }
      type Query {
        something: Something
      }
    `,
    resolvers: {
      Query: { something: () => ({}) },
      Something: {
        fastField: () => 'fast',
        slowField: async () => {
          await hold;
          if (options?.boom) {
            throw new Error('deferred boom');
          }
          const value = 'slow';
          return options?.mapValue ? options.mapValue(value) : value;
        },
        nested: () => ({ name: 'nested-fast' }),
      },
      Nested: {
        slowName: async () => {
          await hold;
          return 'nested-slow';
        },
      },
    },
  });
}

describe('transforms with @defer (gateway-owned)', () => {
  it('RenameTypes on deferred nested fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [new RenameTypes(name => (name === 'Something' ? 'Thing' : name))],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        something: { fastField: 'fast', slowField: 'slow' },
      },
    });
  });

  it('gives a renamed deferred resolver the parent fields it reads', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          user: User
        }
        type User {
          id: ID!
          name: String
          nick: String
        }
      `,
      resolvers: {
        Query: { user: () => ({ id: '1', name: 'Ada' }) },
        User: { nick: (user: { name?: string }) => `${user.name}!` },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new RenameTypes(name => (name === 'User' ? 'Person' : name)),
            new RenameObjectFields((_typeName, fieldName) =>
              fieldName === 'nick' ? 'nickname' : fieldName === 'name' ? 'title' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        {
          user {
            id
            ... @defer {
              nickname
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { user: { id: '1', nickname: 'Ada!' } },
    });
  });

  it('RenameObjectFields on a deferred field', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new RenameObjectFields((typeName, fieldName) =>
              typeName === 'Something' && fieldName === 'slowField' ? 'delayedField' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              delayedField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        something: { fastField: 'fast', delayedField: 'slow' },
      },
    });
  });

  it('RenameRootFields on a deferred root field', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          something: String
          fast: String
        }
      `,
      resolvers: {
        Query: {
          fast: () => 'fast',
          something: async () => {
            await hold;
            return 'slow-root';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new RenameRootFields((_type, fieldName) =>
              fieldName === 'something' ? 'thing' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          fast
          ... @defer {
            thing
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { fast: 'fast' },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: { fast: 'fast', thing: 'slow-root' },
    });
  });

  it('RenameRootTypes with deferred fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        schema {
          query: QueryRoot
        }
        type Something {
          fastField: String!
          slowField: String
        }
        type QueryRoot {
          something: Something
        }
      `,
      resolvers: {
        QueryRoot: { something: () => ({}) },
        Something: {
          fastField: () => 'fast',
          slowField: async () => {
            await hold;
            return 'slow';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [new RenameRootTypes(name => (name === 'QueryRoot' ? 'Query' : name))],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        something: { fastField: 'fast', slowField: 'slow' },
      },
    });
  });

  it('WrapFields with deferred nested selection', async () => {
    // WrapFields can keep `city` on the critical path of the initial payload,
    // so a hold-until-first-chunk gate deadlocks. Use a short delay instead.
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          street: String
          city: String
        }
        type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1', street: 'Main St' }),
        },
        User: {
          city: async () => {
            await setTimeout(40);
            return 'Istanbul';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [new WrapFields('User', ['address'], ['Address'], ['street', 'city'])],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          user {
            id
            address {
              street
              ... @defer {
                city
              }
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result);
    expect(values[0]).toMatchObject({
      data: {
        user: {
          id: '1',
          address: { street: 'Main St' },
        },
      },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        user: {
          id: '1',
          address: { street: 'Main St', city: 'Istanbul' },
        },
      },
    });
  });

  it('HoistField with a deferred hoisted field', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Outer {
          inner: Inner
        }
        type Inner {
          fast: String
          slow: String
        }
        type Query {
          outer: Outer
        }
      `,
      resolvers: {
        Query: { outer: () => ({ inner: {} }) },
        Inner: {
          fast: () => 'fast',
          slow: async () => {
            await hold;
            return 'slow';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new HoistField('Outer', ['inner', 'slow'], 'hoistedSlow'),
            new PruneSchema(),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          outer {
            inner {
              fast
            }
            ... @defer {
              hoistedSlow
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { outer: { inner: { fast: 'fast' } } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        outer: {
          inner: { fast: 'fast' },
          hoistedSlow: 'slow',
        },
      },
    });
  });

  it('MapLeafValues maps deferred scalar results', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new MapLeafValues(
              (_typeName, value) => value,
              (typeName, value) =>
                typeName === 'String' && value === 'slow' ? 'SLOW_MAPPED' : value,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        something: { fastField: 'fast', slowField: 'SLOW_MAPPED' },
      },
    });
  });

  it('TransformCompositeFields renames a deferred field', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          _id: ID!
          slowLabel: String
        }
        type Query {
          product: Product
        }
      `,
      resolvers: {
        Query: { product: () => ({ _id: 'p1' }) },
        Product: {
          slowLabel: async () => {
            await hold;
            return 'label';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new TransformCompositeFields((typeName, fieldName, fieldConfig) => {
              if (typeName === 'Product' && fieldName === '_id') {
                return ['id', fieldConfig];
              }
              if (typeName === 'Product' && fieldName === 'slowLabel') {
                return ['label', fieldConfig];
              }
              return fieldConfig;
            }),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          product {
            id
            ... @defer {
              label
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { product: { id: 'p1' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        product: { id: 'p1', label: 'label' },
      },
    });
  });

  it('renamed types and keys when the whole selection is deferred', async () => {
    const products = [
      { id: '1', name: 'Bolt' },
      { id: '2', name: 'Nut' },
    ];
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String
        }
        type Query {
          products: [Product]
          productsByIds(ids: [ID!]!): [Product]
        }
      `,
      resolvers: {
        Query: {
          products: () => products,
          productsByIds: (_root, { ids }) =>
            ids.map((id: string) => products.find(product => product.id === id)),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: buildSchema(printSchema(schema)),
          executor: executorFromSchema(schema),
          transforms: [
            new RenameTypes(name => (name === 'Product' ? 'Item' : name)),
            new RenameObjectFields((_typeName, fieldName) =>
              fieldName === 'id' ? 'sku' : fieldName === 'name' ? 'title' : fieldName,
            ),
          ],
          merge: {
            Item: {
              selectionSet: '{ sku }',
              fieldName: 'productsByIds',
              key: ({ sku }) => sku,
              argsFromKeys: ids => ({ ids }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ products { ... @defer { title } } }'),
    });
    const { values } = await collectAll(result);
    expect(values[0]).toEqual({ data: { products: [{}, {}] }, hasNext: true });
    expect(mergeIncrementalResults(values)).toEqual({
      data: { products: [{ title: 'Bolt' }, { title: 'Nut' }] },
    });
  });
});

describe('transforms with @defer (subgraph-forwarded)', () => {
  it('RenameTypes still streams deferred fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [new RenameTypes(name => (name === 'Something' ? 'Thing' : name))],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        something: { fastField: 'fast', slowField: 'slow' },
      },
    });
  });

  it('RenameObjectFields still streams deferred fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [
            new RenameObjectFields((typeName, fieldName) =>
              typeName === 'Something' && fieldName === 'slowField' ? 'delayedField' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              delayedField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        something: { fastField: 'fast', delayedField: 'slow' },
      },
    });
  });

  it('WrapFields still streams deferred nested fields', async () => {
    // Same WrapFields + defer path: hold-until-first-chunk deadlocks when city
    // remains on the initial payload critical path.
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          street: String
          city: String
        }
        type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1', street: 'Main St' }),
        },
        User: {
          city: async () => {
            await setTimeout(40);
            return 'Istanbul';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [new WrapFields('User', ['address'], ['Address'], ['street', 'city'])],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          user {
            id
            address {
              street
              ... @defer {
                city
              }
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result);
    expect(values[0]).toMatchObject({
      data: {
        user: {
          id: '1',
          address: { street: 'Main St' },
        },
      },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        user: {
          id: '1',
          address: { street: 'Main St', city: 'Istanbul' },
        },
      },
    });
  });

  it('HoistField still streams a deferred hoisted field', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Outer {
          inner: Inner
        }
        type Inner {
          fast: String
          slow: String
        }
        type Query {
          outer: Outer
        }
      `,
      resolvers: {
        Query: { outer: () => ({ inner: {} }) },
        Inner: {
          fast: () => 'fast',
          slow: async () => {
            await hold;
            return 'slow';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [
            new HoistField('Outer', ['inner', 'slow'], 'hoistedSlow'),
            new PruneSchema(),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          outer {
            inner {
              fast
            }
            ... @defer {
              hoistedSlow
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { outer: { inner: { fast: 'fast' } } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        outer: {
          inner: { fast: 'fast' },
          hoistedSlow: 'slow',
        },
      },
    });
  });

  it('TransformCompositeFields still streams deferred renamed fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          _id: ID!
          slowLabel: String
        }
        type Query {
          product: Product
        }
      `,
      resolvers: {
        Query: { product: () => ({ _id: 'p1' }) },
        Product: {
          slowLabel: async () => {
            await hold;
            return 'label';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [
            new TransformCompositeFields((typeName, fieldName, fieldConfig) => {
              if (typeName === 'Product' && fieldName === '_id') {
                return ['id', fieldConfig];
              }
              if (typeName === 'Product' && fieldName === 'slowLabel') {
                return ['label', fieldConfig];
              }
              return fieldConfig;
            }),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          product {
            id
            ... @defer {
              label
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { product: { id: 'p1' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        product: { id: 'p1', label: 'label' },
      },
    });
  });

  it('MapLeafValues maps values arriving in deferred patches', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [
            new MapLeafValues(
              (_typeName, value) => value,
              (typeName, value) =>
                typeName === 'String' && value === 'slow' ? 'SLOW_MAPPED' : value,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        something: { fastField: 'fast', slowField: 'SLOW_MAPPED' },
      },
    });
  });

  it('surfaces errors from deferred patches', async () => {
    const { hold, release } = createHoldGate();
    const schema = baseSomethingSchema({ hold, boom: true });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    const merged = mergeIncrementalResults(values);
    expect(merged.errors?.some(e => e.message.includes('deferred boom'))).toBe(true);
  });

  it('stops waiting when the operation is aborted', async () => {
    let slowStarted = false;
    let slowFinished = false;
    const { promise: hold, resolve: releaseHold } = Promise.withResolvers<void>();
    const controller = new AbortController();
    // Resolver deliberately ignores controller.signal so the test only passes
    // when the gateway propagates cancellation to the iterator.
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Something {
          fastField: String!
          slowField: String
        }
        type Query {
          something: Something
        }
      `,
      resolvers: {
        Query: { something: () => ({}) },
        Something: {
          fastField: () => 'fast',
          slowField: async () => {
            slowStarted = true;
            await hold;
            slowFinished = true;
            return 'slow';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
      signal: controller.signal,
    });
    expect(isAsyncIterable(result)).toBe(true);
    const iterator = (result as AsyncIterable<ExecutionResult>)[Symbol.asyncIterator]();
    try {
      const first = await iterator.next();
      expect(first.value).toMatchObject({
        data: { something: { fastField: 'fast' } },
        hasNext: true,
      });
      // Wait until the deferred resolver is pending behind the gate.
      while (!slowStarted) {
        await setTimeout(0);
      }
      expect(slowFinished).toBe(false);
      const pendingNext = iterator.next();
      controller.abort();
      // Abort may fulfill or reject the pending read; either settles it
      // without releasing the resolver gate.
      await Promise.allSettled([pendingNext]);
      expect(slowFinished).toBe(false);
    } finally {
      releaseHold();
      await iterator.return?.();
    }
  });
});

describe('TransformQuery + batch-delegate with @defer', () => {
  function buildBooksUsersSchema(options?: {
    defer?: boolean;
    hold?: Promise<void>;
    onSubgraphChunk?: (chunk: ExecutionResult) => void;
  }) {
    const hold = options?.hold ?? Promise.resolve();
    const bookSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String!
          slowBlurb: String
        }
        type UserBooks {
          userId: ID!
          books: [Book!]!
        }
        type Query {
          booksByUserIds(userIds: [ID!]!): [UserBooks!]!
        }
      `,
      resolvers: {
        Query: {
          booksByUserIds: (_root, { userIds }) =>
            userIds.map((userId: string) => ({
              userId,
              books: [
                { id: `${userId}-b1`, title: 'Book 1' },
                { id: `${userId}-b2`, title: 'Book 2' },
              ],
            })),
        },
        Book: {
          slowBlurb: async (book: { id: string }) => {
            await hold;
            return `blurb-${book.id}`;
          },
        },
      },
    });

    const userSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: String!
          email: String!
        }
        type Query {
          usersByIds(ids: [ID!]): [User]
        }
      `,
      resolvers: {
        Query: {
          usersByIds: (_root, args) =>
            args.ids.map((id: string) => ({
              id,
              email: `${id}@test.com`,
            })),
        },
      },
    });

    const queryTransform = new TransformQuery({
      path: ['booksByUserIds'],
      queryTransformer: selectionSet => ({
        kind: Kind.SELECTION_SET,
        selections: [
          { kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'userId' } },
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'books' },
            selectionSet,
          },
        ],
      }),
      resultTransformer: (results, delegationContext) => {
        const userIds = delegationContext.args?.['userIds'];
        const booksByUserIds = results.reduce(
          (
            acc: Record<string, unknown>,
            { userId, books }: { userId: string; books: unknown[] },
          ) => {
            acc[userId] = books;
            return acc;
          },
          {},
        );
        return userIds.map((id: string) => booksByUserIds[id]);
      },
      // Unwrap drops the `books` path segment; rewrite deferred patch paths
      // the same way (graphql-tools#1941 TransformQuery + forward).
      errorPathTransformer: path => path.filter(p => p !== 'books'),
    });

    const baseExecutor = executorFromSchema(bookSchema);
    const bookSubschema: GraphQLSchema | SubschemaConfig = options?.defer
      ? {
          schema: bookSchema,
          defer: true,
          executor: (async request => {
            const result = await baseExecutor(request);
            if (!isAsyncIterable(result)) {
              options?.onSubgraphChunk?.(result as ExecutionResult);
              return result;
            }
            return (async function* () {
              for await (const chunk of result) {
                options?.onSubgraphChunk?.(chunk as ExecutionResult);
                yield chunk;
              }
            })();
          }) as Executor,
        }
      : bookSchema;

    return stitchSchemas({
      subschemas: [bookSubschema, userSchema],
      typeDefs: /* GraphQL */ `
        extend type User {
          books: [Book!]!
        }
      `,
      resolvers: {
        User: {
          books: {
            selectionSet: `{ id }`,
            resolve: (user, _args, context, info) =>
              batchDelegateToSchema({
                schema: bookSubschema,
                operation: 'query' as OperationTypeNode,
                fieldName: 'booksByUserIds',
                key: user.id,
                argsFromKeys: userIds => ({ userIds }),
                context,
                info,
                transforms: [queryTransform],
                returnType: new GraphQLList(
                  new GraphQLList(info.schema.getType('Book') as GraphQLObjectType),
                ),
              }),
          },
        },
      },
    });
  }

  const deferredBooksQuery = /* GraphQL */ `
    query {
      usersByIds(ids: ["u1", "u2"]) {
        id
        books {
          id
          title
          ... @defer {
            slowBlurb
          }
        }
      }
    }
  `;

  const expectedMergedBooks = {
    usersByIds: [
      {
        id: 'u1',
        books: [
          { id: 'u1-b1', title: 'Book 1', slowBlurb: 'blurb-u1-b1' },
          { id: 'u1-b2', title: 'Book 2', slowBlurb: 'blurb-u1-b2' },
        ],
      },
      {
        id: 'u2',
        books: [
          { id: 'u2-b1', title: 'Book 1', slowBlurb: 'blurb-u2-b1' },
          { id: 'u2-b2', title: 'Book 2', slowBlurb: 'blurb-u2-b2' },
        ],
      },
    ],
  };

  it('gateway-owned: deferred book fields via TransformQuery batch', async () => {
    const { hold, release } = createHoldGate();
    const schema = buildBooksUsersSchema({ hold });
    const result = await normalizedExecutor({
      schema,
      document: parse(deferredBooksQuery),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: {
        usersByIds: [
          {
            id: 'u1',
            books: [
              { id: 'u1-b1', title: 'Book 1' },
              { id: 'u1-b2', title: 'Book 2' },
            ],
          },
          {
            id: 'u2',
            books: [
              { id: 'u2-b1', title: 'Book 1' },
              { id: 'u2-b2', title: 'Book 2' },
            ],
          },
        ],
      },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values).data).toMatchObject(expectedMergedBooks);
  });

  it('forwarded: TransformQuery unwrap rewrites deferred patch paths', async () => {
    const { hold, release } = createHoldGate();
    const subgraphChunks: ExecutionResult[] = [];
    const schema = buildBooksUsersSchema({
      defer: true,
      hold,
      onSubgraphChunk: chunk => subgraphChunks.push(chunk),
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(deferredBooksQuery),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: {
        usersByIds: [
          {
            id: 'u1',
            books: [
              { id: 'u1-b1', title: 'Book 1' },
              { id: 'u1-b2', title: 'Book 2' },
            ],
          },
          {
            id: 'u2',
            books: [
              { id: 'u2-b1', title: 'Book 1' },
              { id: 'u2-b2', title: 'Book 2' },
            ],
          },
        ],
      },
      hasNext: true,
    });
    // Upstream deferred patches include the books segment before TransformQuery unwrap.
    const upstreamPaths = subgraphChunks.flatMap(
      chunk => chunk.incremental?.map(inc => inc.path).filter(Boolean) ?? [],
    );
    expect(upstreamPaths.some(path => path?.includes('books'))).toBe(true);
    // Gateway rewrites those to full client paths for each user and book.
    const clientPaths = values.flatMap(
      chunk => chunk.incremental?.map(inc => inc.path).filter(Boolean) ?? [],
    );
    expect(clientPaths).toEqual(
      expect.arrayContaining([
        ['usersByIds', 0, 'books', 0],
        ['usersByIds', 0, 'books', 1],
        ['usersByIds', 1, 'books', 0],
        ['usersByIds', 1, 'books', 1],
      ]),
    );
    expect(mergeIncrementalResults(values).data).toMatchObject(expectedMergedBooks);
  });
});

describe('transforms with @defer (subgraph-forwarded) - root renames', () => {
  it('RenameRootFields still streams a deferred root field', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          something: String
          fast: String
        }
      `,
      resolvers: {
        Query: {
          fast: () => 'fast',
          something: async () => {
            await hold;
            return 'slow-root';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [
            new RenameRootFields((_type, fieldName) =>
              fieldName === 'something' ? 'thing' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          fast
          ... @defer {
            thing
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { fast: 'fast' },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: { fast: 'fast', thing: 'slow-root' },
    });
  });

  it('RenameRootTypes still streams deferred fields', async () => {
    const { hold, release } = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        schema {
          query: QueryRoot
        }
        type Something {
          fastField: String!
          slowField: String
        }
        type QueryRoot {
          something: Something
        }
      `,
      resolvers: {
        QueryRoot: { something: () => ({}) },
        Something: {
          fastField: () => 'fast',
          slowField: async () => {
            await hold;
            return 'slow';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
          transforms: [new RenameRootTypes(name => (name === 'QueryRoot' ? 'Query' : name))],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          something {
            fastField
            ... @defer {
              slowField
            }
          }
        }
      `),
    });
    const { values } = await collectAll(result, release);
    expect(values[0]).toMatchObject({
      data: { something: { fastField: 'fast' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toMatchObject({
      data: {
        something: { fastField: 'fast', slowField: 'slow' },
      },
    });
  });
});
