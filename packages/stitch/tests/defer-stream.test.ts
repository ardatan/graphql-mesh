import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { buildSchema, parse, print, printSchema, type GraphQLSchema } from 'graphql';
import _ from 'lodash';
import { createDefaultExecutor, type SubschemaConfig } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { asArray, isAsyncIterable, mergeDeep, type ExecutionResult } from '@graphql-tools/utils';
import { RenameObjectFields, wrapSchema } from '@graphql-tools/wrap';
import { stitchSchemas } from '../src/index.js';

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
          if (incremental.items != null) {
            // Preserve null list elements and place each at path index + offset.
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
          result.errors = result.errors || [];
          result.errors = [...result.errors, ...incremental.errors];
        }
      }
    }
  }
  return result;
}

function createHoldGate() {
  const { promise: hold, resolve } = Promise.withResolvers<void>();
  return { hold, release: () => resolve() };
}

/** Collect incremental results; call `afterFirst` once the initial payload arrives. */
async function collectIncremental(
  result: unknown,
  afterFirst?: () => void,
): Promise<{ values: ExecutionResult[] }> {
  const values: ExecutionResult[] = [];
  const releaseOnce = (() => {
    let released = false;
    return () => {
      if (!released) {
        released = true;
        afterFirst?.();
      }
    };
  })();
  if (!isAsyncIterable(result)) {
    values.push(result as ExecutionResult);
    releaseOnce();
    return { values };
  }
  try {
    for await (const value of result) {
      if ((value as ExecutionResult).incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if ((value as ExecutionResult).errors) {
        throw new Error(`Unexpected error: ${(value as ExecutionResult).errors}`);
      }
      values.push(value as ExecutionResult);
      releaseOnce();
    }
  } finally {
    releaseOnce();
  }
  return { values };
}

describe('Defer/Stream within stitching', () => {
  describe('single proxied schema', () => {
    // Mutable hold so each test can install a fresh gate the resolvers await.
    const slowHold = { current: Promise.resolve() };
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Something {
          fastField: String!
          slowField: String
        }
        type Query {
          fastField: String!
          slowField: String
          something: Something
          list: [String]
        }
      `,
      resolvers: {
        Query: {
          fastField: () => 'I am speed',
          slowField: async () => {
            await slowHold.current;
            return 'I am slow';
          },
          something: () => ({}),
          list: async function* () {
            yield 'a';
            await setTimeout(50);
            yield 'b';
            await setTimeout(50);
            yield 'c';
          },
        },
        Something: {
          fastField: () => 'I am speed',
          slowField: async () => {
            await slowHold.current;
            return 'I am slow';
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({ subschemas: [schema] });

    it('defers root fields without waiting for the slow field', async () => {
      const gate = createHoldGate();
      slowHold.current = gate.hold;
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            fastField
            ... @defer {
              slowField
            }
          }
        `),
      });
      const { values } = await collectIncremental(result, gate.release);
      expect(values[0]).toMatchObject({
        data: { fastField: 'I am speed' },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          fastField: 'I am speed',
          slowField: 'I am slow',
        },
      });
    });

    it('defers nested proxied fields without waiting for the slow field', async () => {
      // Regression for https://github.com/graphql-hive/gateway/discussions/845
      const gate = createHoldGate();
      slowHold.current = gate.hold;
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
      const { values } = await collectIncremental(result, gate.release);
      expect(values[0]).toMatchObject({
        data: { something: { fastField: 'I am speed' } },
        hasNext: true,
      });
      expect(values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          something: {
            fastField: 'I am speed',
            slowField: 'I am slow',
          },
        },
      });
    });

    it('streams list fields', async () => {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            list @stream(initialCount: 1)
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { list: ['a'] },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: { list: ['a', 'b', 'c'] },
      });
    });

    it('streams nested proxied list fields (graphql-tools#1941)', async () => {
      // Gateway-owned: nested @stream is stripped from the subgraph request so
      // the full list resolves in one shot and graphql-js streams locally.
      const nestedSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            test: [String]
          }
          type Query {
            object: Object
          }
        `,
        resolvers: {
          Object: {
            test: () => ['test1', 'test2'],
          },
          Query: {
            object: () => ({}),
          },
        },
      });
      const nestedGateway = stitchSchemas({ subschemas: [nestedSchema] });
      const result = await normalizedExecutor({
        schema: nestedGateway,
        document: parse(/* GraphQL */ `
          query {
            object {
              test @stream(initialCount: 1)
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { test: ['test1'] } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: { object: { test: ['test1', 'test2'] } },
      });
    });
  });

  describe('merged deferred patches from multiple subschemas', () => {
    const schema1 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Object {
          id: ID!
          field1: String
        }
        type Query {
          object(id: ID!): Object
        }
      `,
      resolvers: {
        Query: {
          object: async (_: unknown, { id }: { id: string }) => {
            await setTimeout(80);
            return { id, field1: 'field1' };
          },
        },
      },
    });

    const schema2 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Object {
          id: ID!
          field2: String
        }
        type Query {
          object(id: ID!): Object
        }
      `,
      resolvers: {
        Query: {
          object: async (_: unknown, { id }: { id: string }) => {
            await setTimeout(160);
            return { id, field2: 'field2' };
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: schema1,
          merge: {
            Object: {
              selectionSet: '{ id }',
              fieldName: 'object',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          schema: schema2,
          merge: {
            Object: {
              selectionSet: '{ id }',
              fieldName: 'object',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
    });

    it('merges deferred fields from multiple subschemas', async () => {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              id
              ... @defer {
                field1
                field2
              }
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { id: '1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          object: {
            id: '1',
            field1: 'field1',
            field2: 'field2',
          },
        },
      });
    });

    it('merges nested deferred fields from multiple subschemas independently', async () => {
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            field: Subtype
          }
          type Subtype {
            id: ID!
            subfield1: String
          }
          type Query {
            object: Object
            field(id: ID!): Subtype
          }
        `,
        resolvers: {
          Query: {
            object: () => ({ field: { id: '1' } }),
            field: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(80);
              return { id, subfield1: 'subfield1' };
            },
          },
        },
      });

      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            field: Subtype
          }
          type Subtype {
            id: ID!
            subfield2: String
          }
          type Query {
            object: Object
            field(id: ID!): Subtype
          }
        `,
        resolvers: {
          Query: {
            object: () => ({ field: { id: '1' } }),
            field: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(160);
              return { id, subfield2: 'subfield2' };
            },
          },
        },
      });

      const stitched = stitchSchemas({
        subschemas: [
          {
            schema: schemaA,
            merge: {
              Subtype: {
                selectionSet: '{ id }',
                fieldName: 'field',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: schemaB,
            merge: {
              Subtype: {
                selectionSet: '{ id }',
                fieldName: 'field',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });

      // Keep the merge key (`id`) outside @defer so the parent object can be
      // established; deferred selections from each subschema then resolve as
      // independent incremental patches across stitched schemas.
      const result = await normalizedExecutor({
        schema: stitched,
        document: parse(/* GraphQL */ `
          query {
            object {
              field {
                id
                ... @defer {
                  subfield1
                }
                ... @defer {
                  subfield2
                }
              }
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { field: { id: '1' } } },
        hasNext: true,
      });
      expect(values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          object: {
            field: {
              id: '1',
              subfield1: 'subfield1',
              subfield2: 'subfield2',
            },
          },
        },
      });
    });
  });

  describe('errors in deferred patches', () => {
    it('surfaces resolver errors on deferred fields', async () => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Something {
            fastField: String!
            boom: String
          }
          type Query {
            something: Something
          }
        `,
        resolvers: {
          Query: {
            something: () => ({}),
          },
          Something: {
            fastField: () => 'ok',
            boom: async () => {
              await setTimeout(50);
              throw new Error('deferred boom');
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({ subschemas: [schema] });
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            something {
              fastField
              ... @defer {
                boom
              }
            }
          }
        `),
      });
      expect(isAsyncIterable(result)).toBe(true);
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      expect(values[0]).toMatchObject({
        data: { something: { fastField: 'ok' } },
        hasNext: true,
      });
      const merged = mergeIncrementalResults(values);
      expect(merged.errors?.some(e => e.message.includes('deferred boom'))).toBe(true);
    });
  });

  describe('deferred fragment spreads', () => {
    it('keeps key dependencies when a deferred named fragment is omitted', async () => {
      const schema1 = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            field1: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: () => ({ id: '1', field1: 'f1' }),
          },
        },
      });
      const schema2 = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            field2: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: async () => {
              await setTimeout(80);
              return { id: '1', field2: 'f2' };
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({
        subschemas: [
          {
            schema: schema1,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: schema2,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              field1
              ...DeferredFields @defer
            }
          }
          fragment DeferredFields on Object {
            id
            field2
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { field1: 'f1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values).data).toMatchObject({
        object: { field1: 'f1', field2: 'f2' },
      });
    });
  });

  describe('selections without data for the first payload', () => {
    const parts = [
      { id: '1', name: 'Bolt', dims: { w: 1 }, maker: { id: 'm1' } },
      { id: '2', name: 'Nut', dims: { w: 2 }, maker: { id: 'm2' } },
    ];
    const partsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
          other: Part
          parts: [Part]
          nullParts: [Part]
          partById(id: ID!): Part
          matrix: [[Part]]
          groups: [Group]
          missingPart: Part
          failingPart: Part
          node: Node
          item: Item
          count: Int
          store: Store
          partsByIds(ids: [ID!]!): [Part]
        }
        type Mutation {
          touch: Part
        }
        type Subscription {
          touched: Part
          touchedTwice: Part
          touchedMany: [Part]
          missingTouched: Part
        }
        interface Node {
          id: ID!
          name: String
        }
        union Item = Part | Store
        type Part implements Node {
          id: ID!
          name: String
          nick: String
          boom: String
          dims: Dims
          maker: Maker
        }
        type Dims {
          w: Int
        }
        type Maker {
          id: ID!
        }
        type Store {
          city: String
          address: Address
        }
        type Address {
          street: String
        }
        type Group {
          id: ID!
          parts: [Part]
        }
      `,
      resolvers: {
        Query: {
          part: () => parts[0],
          other: () => parts[1],
          parts: () => [parts[0], null, parts[1]],
          nullParts: () => null,
          partById: (_root, { id }) => parts.find(part => part.id === id),
          matrix: () => [parts, null, [null, parts[1]]],
          groups: () => [
            { id: 'g1', parts: [parts[0], parts[1]] },
            null,
            { id: 'g2', parts: [null, parts[1]] },
          ],
          failingPart: () => {
            throw new Error('failing part');
          },
          node: () => parts[0],
          item: () => parts[0],
          count: () => 2,
          store: () => ({ city: 'Izmir', address: { street: 'First' } }),
          partsByIds: (_root, { ids }) => ids.map((id: string) => parts.find(p => p.id === id)),
        },
        Mutation: { touch: () => parts[0] },
        Subscription: {
          touched: {
            async *subscribe() {
              yield { touched: parts[0] };
            },
          },
          touchedTwice: {
            async *subscribe() {
              yield { touchedTwice: parts[0] };
              yield { touchedTwice: parts[1] };
            },
          },
          touchedMany: {
            async *subscribe() {
              yield { touchedMany: [parts[0], null, parts[1]] };
            },
          },
          missingTouched: {
            async *subscribe() {
              yield { missingTouched: null };
            },
          },
        },
        Node: { __resolveType: () => 'Part' },
        Item: { __resolveType: () => 'Part' },
        Part: {
          nick: part => `${part.name}!`,
          boom: () => {
            throw new Error('boom');
          },
        },
      },
    });
    const pricesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricesByIds(ids: [ID!]!): [Part]
          priceById(id: ID!): Part
          makersByIds(ids: [ID!]!): [Maker]
        }
        type Part {
          id: ID!
          price: Int
          stock: Int
          nested: Nested
        }
        type Nested {
          stock: Int
        }
        type Maker {
          id: ID!
          title: String
        }
      `,
      resolvers: {
        Query: {
          pricesByIds: (_root, { ids }) => ids.map((id: string) => ({ id, price: +id * 10 })),
          priceById: (_root, { id }) => ({ id, price: +id * 10 }),
          makersByIds: (_root, { ids }) => ids.map((id: string) => ({ id, title: `Title ${id}` })),
        },
        Part: {
          stock: () => {
            throw new Error('no stock');
          },
          nested: () => ({}),
        },
        Nested: {
          stock: () => {
            throw new Error('no nested stock');
          },
        },
      },
    });

    function createGateway({
      batch = false,
      local = false,
      keyed = true,
      batchedMerge = true,
      partsKeys = { Part: batchedMerge ? 'partsByIds' : 'partById' } as Record<string, string>,
    } = {}) {
      const requests: string[] = [];
      const subschema = (schema: GraphQLSchema, keys: Record<string, string>): SubschemaConfig => {
        const executor = executorFromSchema(schema);
        return {
          // Without resolvers, the gateway has to ask the subgraph for each field.
          schema: local ? schema : buildSchema(printSchema(schema)),
          batch,
          executor: request => {
            requests.push(print(request.document).replace(/\s+/g, ' '));
            return executor(request);
          },
          merge: keyed
            ? _.mapValues(keys, fieldName =>
                batchedMerge
                  ? {
                      selectionSet: '{ id }',
                      fieldName,
                      key: ({ id }) => id,
                      argsFromKeys: ids => ({ ids }),
                    }
                  : {
                      selectionSet: '{ id }',
                      fieldName,
                      args: ({ id }) => ({ id }),
                    },
              )
            : undefined,
        };
      };
      const schema = stitchSchemas({
        subschemas: [
          subschema(partsSchema, partsKeys),
          ...(keyed
            ? [
                subschema(
                  pricesSchema,
                  batchedMerge
                    ? { Part: 'pricesByIds', Maker: 'makersByIds' }
                    : { Part: 'priceById', Maker: 'makersByIds' },
                ),
              ]
            : []),
        ],
      });
      return { schema, requests };
    }

    async function execute(schema: GraphQLSchema, query: string, variableValues?: object) {
      const result = await normalizedExecutor({ schema, document: parse(query), variableValues });
      const values: ExecutionResult[] = [];
      if (isAsyncIterable(result)) {
        for await (const value of result) {
          values.push(value as ExecutionResult);
        }
      } else {
        values.push(result);
      }
      const first = _.cloneDeep(values[0]!);
      const { data, errors } = mergeIncrementalResults(values);
      return { first, data, errors, messages: errors?.map(error => error.message) };
    }

    const ownFieldQueries = {
      'root field': '{ part { ... @defer { x: name } } }',
      'root field with only __typename left': '{ part { __typename ... @defer { name } } }',
      'one of several root fields': '{ part { ... @defer { name } } other { name } count }',
      'all root fields': '{ part { ... @defer { name } } other { ... @defer { nick } } }',
      'several fragments':
        '{ part { ... @defer(label: "a") { name } ... @defer(label: "b") { nick } } }',
      'nested fragments': '{ part { ... @defer { name ... @defer { nick } } } }',
      'object fields': '{ part { ... @defer { dims { w } } } }',
      'nested object': '{ part { name dims { ... @defer { w } } } }',
      'nested object of a type without keys':
        '{ store { city address { ... @defer { street } } } }',
      list: '{ parts { ... @defer { name } } }',
      'named fragment': '{ part { ...F @defer } } fragment F on Part { name }',
      'fragment in a named fragment':
        '{ part { ...F } } fragment F on Part { ... @defer { name nick } }',
      'named fragment with and without @defer':
        '{ part { ...F } other { ...F @defer } } fragment F on Part { name }',
      interface: '{ node { ... @defer { name } } }',
      'object type of an interface': '{ node { ... on Part @defer { nick } } }',
      union: '{ item { ... on Part @defer { name } ... on Store { city } } }',
      'root fragment': '{ ... @defer { part { ... @defer { name } } } }',
      mutation: 'mutation { touch { ... @defer { name } } }',
      subscription: 'subscription { touched { ... @defer { name } } }',
      'subscription with the key': 'subscription { touched { id ... @defer { name } } }',
      'null parent': '{ missingPart { ... @defer { name } } }',
      'failing parent': '{ failingPart { ... @defer { name } } }',
      'failing field': '{ part { ... @defer { boom name } } }',
      'root field without the key': '{ part { nick ... @defer { name } } }',
      'alias named like the key': '{ part { ... @defer { id: name } } }',
      'alias named like the key, beside another field':
        '{ part { ... @defer { id: name price } } }',
      'skipped fields': '{ part { nick @skip(if: true) ... @defer { name } } }',
      'streamed list': '{ parts @stream(initialCount: 1) { ... @defer { name } } }',
    };
    const otherSubgraphQueries = {
      'field of another subgraph without the key': '{ part { nick ... @defer { price } } }',
      'subscription with a deferred object of both subgraphs':
        'subscription { touched { ... @defer { maker { title } } } }',
      'subscription field of another subgraph':
        'subscription { touched { id ... @defer { price } } }',
      'subscription field of another subgraph without the key':
        'subscription { touched { ... @defer { price } } }',
      'subscription field of another subgraph beside a local field':
        'subscription { touched { name ... @defer { nick price } } }',
      'subscription fields of both subgraphs':
        'subscription { touched { ... @defer { name price } } }',
      'subscription alias of another subgraph':
        'subscription { touched { id ... @defer { p: price } } }',
      'subscription list': 'subscription { touchedMany { id ... @defer { price } } }',
      'subscription null parent': 'subscription { missingTouched { id ... @defer { price } } }',
      'field of another subgraph': '{ part { ... @defer { price } } }',
      'fields of both subgraphs': '{ parts { ... @defer { name price } } }',
      'nested object of both subgraphs': '{ part { name maker { ... @defer { title } } } }',
      'fields of an interface object': '{ node { ... on Part @defer { name price } } }',
    };

    describe.each([
      ['type merging', {}],
      ['type merging with batching', { batch: true }],
      ['type merging with a local schema', { local: true }],
      ['a remote schema without type merging', { keyed: false }],
      ['a local schema without type merging', { keyed: false, local: true }],
    ])('with %s', (_name, options: Parameters<typeof createGateway>[0] & object) => {
      const queries =
        options.keyed === false ? ownFieldQueries : { ...ownFieldQueries, ...otherSubgraphQueries };
      it.each(Object.entries(queries))('%s', async (_name, query) => {
        const { schema } = createGateway(options);
        const { data, messages } = await execute(schema, query);
        const expected = await execute(schema, query.replace(/@(defer|stream)(\([^)]*\))?/g, ''));
        expect({ data, messages }).toEqual({ data: expected.data, messages: expected.messages });
      });

      it.each([true, false])('@defer(if: %s)', async deferred => {
        const { schema } = createGateway(options);
        const query = 'query ($if: Boolean!) { part { ... @defer(if: $if) { name } } }';
        const { first, data } = await execute(schema, query, { if: deferred });
        expect(first.data).toEqual({ part: deferred ? {} : { name: 'Bolt' } });
        expect(data).toEqual({ part: { name: 'Bolt' } });
      });
    });

    it('selects the key for the first payload and loads the fields later', async () => {
      const { schema, requests } = createGateway({ batch: true });
      const { first } = await execute(schema, '{ part { ... @defer { name nick } } }');
      expect(first).toEqual({ data: { part: {} }, hasNext: true });
      expect(requests).toEqual([
        '{ part { __typename id } }',
        'query ($_v0_ids: [ID!]!, $_v1_ids: [ID!]!) { _v0_partsByIds: partsByIds(ids: $_v0_ids) { name } _v1_partsByIds: partsByIds(ids: $_v1_ids) { nick } }',
      ]);
    });

    it('keeps the fields in the first request when there is no key', async () => {
      const { schema, requests } = createGateway({ keyed: false });
      const { first } = await execute(schema, '{ store { ... @defer { city } } }');
      expect(first).toEqual({ data: { store: {} }, hasNext: true });
      expect(requests).toEqual(['{ store { ... { city } } }']);
    });

    // The gateway runs the resolver of `nick`, but still needs the key to load `price`.
    it.each([
      ['{ part { name ... @defer { nick price } } }', '{ part { __typename name id } }'],
      ['{ parts { name ... @defer { nick price } } }', '{ parts { __typename name id } }'],
      [
        '{ part { name ... @defer { nick ... @defer { price } } } }',
        '{ part { __typename name id } }',
      ],
      [
        '{ node { name ... on Part @defer { nick price } } }',
        '{ node { __typename name ... on Part { id } } }',
      ],
      ['{ part { name ... @defer { nick } } }', '{ part { name } }'],
      ['{ part { id name ... @defer { nick price } } }', '{ part { id name } }'],
    ])('selects the key beside fields with local resolvers: %s', async (query, firstRequest) => {
      const { schema, requests } = createGateway({ local: true, partsKeys: {} });
      const { first, data, messages } = await execute(schema, query);
      expect(requests[0]).toBe(firstRequest);
      expect(JSON.stringify(first)).not.toContain('nick');
      const expected = await execute(schema, query.replaceAll('@defer', ''));
      expect({ data, messages }).toEqual({ data: expected.data, messages: undefined });
    });

    it.each([
      ['the same subgraph', '{ part { id ... @defer { boom } } }', 'boom', 'boom'],
      ['another subgraph', '{ part { id ... @defer { stock } } }', 'no stock', 'stock'],
    ])('reports errors of fields from %s at their path', async (_name, query, message, field) => {
      for (const batch of [true, false]) {
        const { schema } = createGateway({ batch });
        const { errors } = await execute(schema, query);
        expect(errors?.map(error => ({ message: error.message, path: error.path }))).toEqual([
          { message, path: ['part', field] },
        ]);
      }
    });

    it.each([true, false])(
      'reports each list item error at its own path with batched merge %s',
      async batchedMerge => {
        const { schema } = createGateway({ batchedMerge });
        const cases: Array<[string, Array<Array<string | number>>]> = [
          [
            '{ parts { id stock } }',
            [
              ['parts', 0, 'stock'],
              ['parts', 2, 'stock'],
            ],
          ],
          [
            '{ parts { id ... @defer { stock } } }',
            [
              ['parts', 0, 'stock'],
              ['parts', 2, 'stock'],
            ],
          ],
          [
            '{ parts { ... @defer { stock } } }',
            [
              ['parts', 0, 'stock'],
              ['parts', 2, 'stock'],
            ],
          ],
          [
            '{ parts { id ... @defer { s: stock } } }',
            [
              ['parts', 0, 's'],
              ['parts', 2, 's'],
            ],
          ],
          [
            '{ parts { id ... @defer { nested { stock } } } }',
            [
              ['parts', 0, 'nested', 'stock'],
              ['parts', 2, 'nested', 'stock'],
            ],
          ],
          [
            '{ matrix { id ... @defer { stock } } }',
            [
              ['matrix', 0, 0, 'stock'],
              ['matrix', 0, 1, 'stock'],
              ['matrix', 2, 1, 'stock'],
            ],
          ],
          [
            '{ groups { parts { id ... @defer { stock } } } }',
            [
              ['groups', 0, 'parts', 0, 'stock'],
              ['groups', 0, 'parts', 1, 'stock'],
              ['groups', 2, 'parts', 1, 'stock'],
            ],
          ],
          [
            '{ parts @stream(initialCount: 1) { id ... @defer { stock } } }',
            [
              ['parts', 0, 'stock'],
              ['parts', 2, 'stock'],
            ],
          ],
          [
            '{ parts { boom ... @defer { name } } }',
            [
              ['parts', 0, 'boom'],
              ['parts', 2, 'boom'],
            ],
          ],
          [
            '{ parts { id ... @defer { boom } } }',
            [
              ['parts', 0, 'boom'],
              ['parts', 2, 'boom'],
            ],
          ],
          [
            '{ parts { id stock @defer } }',
            [
              ['parts', 0, 'stock'],
              ['parts', 2, 'stock'],
            ],
          ],
        ];
        for (const [query, paths] of cases) {
          const { data, errors } = await execute(schema, query);
          expect(errors?.map(error => error.path)).toEqual(paths);
          expect(data).toBeDefined();
        }
        expect((await execute(schema, '{ parts { id ... @defer { stock } } }')).data).toEqual({
          parts: [{ id: '1', stock: null }, null, { id: '2', stock: null }],
        });
        const nullList = await execute(schema, '{ nullParts { id ... @defer { stock } } }');
        expect(nullList.data).toEqual({ nullParts: null });
        expect(nullList.errors).toBeUndefined();
      },
    );

    it('loads a deferred field of another subgraph after each subscription event', async () => {
      const { schema } = createGateway();
      const result = await normalizedExecutor({
        schema,
        document: parse('subscription { touchedTwice { id ... @defer { price } } }'),
      });
      expect(isAsyncIterable(result)).toBe(true);
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      expect(values[0]).toEqual({ data: { touchedTwice: { id: '1' } }, hasNext: true });
      expect(values[1]).toMatchObject({
        incremental: [{ data: { price: 10 }, path: ['touchedTwice'] }],
      });
      expect(values[2]).toEqual({ data: { touchedTwice: { id: '2' } }, hasNext: true });
      expect(values[3]).toMatchObject({
        incremental: [{ data: { price: 20 }, path: ['touchedTwice'] }],
      });
    });

    it('reports a later subgraph error on the subscription event that failed', async () => {
      const { schema } = createGateway();
      const { data, errors } = await execute(
        schema,
        'subscription { touched { id ... @defer { stock } } }',
      );
      expect(data).toEqual({ touched: { id: '1', stock: null } });
      expect(errors?.map(error => ({ message: error.message, path: error.path }))).toEqual([
        { message: 'no stock', path: ['touched', 'stock'] },
      ]);
    });

    it('keeps the requests of a subscription that does not defer', async () => {
      const { schema, requests } = createGateway({ batch: true });
      await execute(schema, 'subscription { touched { id price } }');
      expect(requests).toEqual([
        'subscription { touched { __typename id } }',
        'query ($ids: [ID!]!) { pricesByIds(ids: $ids) { price } }',
      ]);
    });

    it('loads deferred fields later when the subscription subgraph has defer: true', async () => {
      const requests: string[] = [];
      const partsExecutor = executorFromSchema(partsSchema);
      const pricesExecutor = executorFromSchema(pricesSchema);
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: buildSchema(printSchema(partsSchema)),
            defer: true,
            executor: request => {
              requests.push(print(request.document).replace(/\s+/g, ' '));
              return partsExecutor(request);
            },
            merge: {
              Part: {
                selectionSet: '{ id }',
                fieldName: 'partsByIds',
                key: ({ id }) => id,
                argsFromKeys: ids => ({ ids }),
              },
            },
          },
          {
            schema: buildSchema(printSchema(pricesSchema)),
            executor: pricesExecutor,
            merge: {
              Part: {
                selectionSet: '{ id }',
                fieldName: 'pricesByIds',
                key: ({ id }) => id,
                argsFromKeys: ids => ({ ids }),
              },
            },
          },
        ],
      });
      const { first, data } = await execute(
        schema,
        'subscription { touched { id ... @defer { price } } }',
      );
      expect(first).toEqual({ data: { touched: { id: '1' } }, hasNext: true });
      expect(data).toEqual({ touched: { id: '1', price: 10 } });
      expect(requests[0]).toBe('subscription { touched { id } }');
    });

    it('does not change requests that already have the key', async () => {
      const { schema, requests } = createGateway();
      await execute(schema, '{ part { id ... @defer { name } } }');
      expect(requests).toEqual([
        '{ part { id } }',
        'query ($ids: [ID!]!) { partsByIds(ids: $ids) { name } }',
      ]);
    });

    it('does not change list requests when no field fails', async () => {
      const { schema, requests } = createGateway({ batch: true });
      const { data, errors } = await execute(schema, '{ parts { id ... @defer { name price } } }');
      expect(errors).toBeUndefined();
      expect(data).toEqual({
        parts: [{ id: '1', name: 'Bolt', price: 10 }, null, { id: '2', name: 'Nut', price: 20 }],
      });
      expect(requests).toEqual([
        '{ parts { id } }',
        'query ($ids: [ID!]!) { partsByIds(ids: $ids) { name } }',
        'query ($ids: [ID!]!) { pricesByIds(ids: $ids) { price } }',
      ]);
    });
  });

  describe('requests for deferred fields of merged entities', () => {
    const parts = {
      p1: { id: 'p1', name: 'Bolt', maker: { id: 'm1' }, makers: [{ id: 'm1' }, { id: 'm2' }] },
      p2: { id: 'p2', name: 'Nut', maker: { id: 'm2' }, makers: [] },
    };
    const makers = {
      m1: { id: 'm1', title: 'Acme', top: { id: 'p2' } },
      m2: { id: 'm2', title: 'Globex', top: { id: 'p1' } },
    };
    const partsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
          parts: [Part]
          partById(id: ID!): Part
          partsByIds(ids: [ID!]!): [Part]
        }
        type Part {
          id: ID!
          name: String
          maker: Maker
          makers: [Maker]
          brokenMaker: Maker
        }
        type Maker {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          part: () => parts.p1,
          parts: () => Object.values(parts),
          partById: (_root, { id }) => _.get(parts, id),
          partsByIds: (_root, { ids }) => _.at(parts, ids),
        },
        Part: {
          brokenMaker: () => {
            throw new Error('no maker');
          },
        },
      },
    });
    const makersSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricedPartById(id: ID!): Part
          pricedPartsByIds(ids: [ID!]!): [Part]
          makerById(id: ID!): Maker
          makersByIds(ids: [ID!]!): [Maker]
        }
        type Part {
          id: ID!
          price: Int
        }
        type Maker {
          id: ID!
          title: String
          top: Part
        }
      `,
      resolvers: {
        Query: {
          pricedPartById: (_root, { id }) => ({ id, price: 5 }),
          pricedPartsByIds: (_root, { ids }) => ids.map((id: string) => ({ id, price: 5 })),
          makerById: (_root, { id }) => _.get(makers, id),
          makersByIds: (_root, { ids }) => _.at(makers, ids),
        },
      },
    });

    async function execute(query: string, merging: string, executors: string) {
      const requests: string[] = [];
      const [partsMerging, makersMerging] = merging === 'mixed' ? ['single', 'batched'] : [merging];
      const subschema = (
        schema: GraphQLSchema,
        merging: string | undefined,
        fieldNames: Record<string, [single: string, batched: string]>,
      ): SubschemaConfig => {
        const executor = executorFromSchema(schema);
        return {
          schema,
          executor: request => {
            requests.push(print(request.document) + inspect(request.variables));
            if (requests.length > 50) {
              throw new Error('Too many requests');
            }
            return executors === 'sync'
              ? executor(request)
              : setTimeout(0).then(() => executor(request));
          },
          merge: _.mapValues(fieldNames, ([single, batched]) =>
            merging === 'single'
              ? { selectionSet: '{ id }', fieldName: single, args: ({ id }) => ({ id }) }
              : {
                  selectionSet: '{ id }',
                  fieldName: batched,
                  key: ({ id }) => id,
                  argsFromKeys: ids => ({ ids }),
                },
          ),
        };
      };
      const schema = stitchSchemas({
        subschemas: [
          subschema(partsSchema, partsMerging, { Part: ['partById', 'partsByIds'] }),
          subschema(makersSchema, makersMerging ?? partsMerging, {
            Part: ['pricedPartById', 'pricedPartsByIds'],
            Maker: ['makerById', 'makersByIds'],
          }),
        ],
      });
      const result = await normalizedExecutor({ schema, document: parse(query) });
      const values: ExecutionResult[] = [];
      if (isAsyncIterable(result)) {
        for await (const value of result) {
          values.push(value as ExecutionResult);
        }
      } else {
        values.push(result);
      }
      return { ...mergeIncrementalResults(values), requests };
    }

    describe.each(
      ['single', 'mixed', 'batched'].flatMap(merging =>
        ['sync', 'async'].map(executors => [merging, executors] as const),
      ),
    )('with %s merging and %s executors', (merging, executors) => {
      it.each([
        // [query, requests with single merging, with mixed merging, with batched merging]
        ['{ part { id ... @defer { maker { title } } } }', 3, 3, 3],
        ['{ part { id ... @defer { maker { id ... @defer { title } } } } }', 3, 3, 3],
        ['{ part { id ... @defer { maker { title } name } } }', 4, 4, 4],
        ['{ part { id ... @defer { name maker { title } } } }', 4, 4, 4],
        ['{ part { id ... @defer { maker { title } price name } } }', 5, 5, 5],
        ['{ part { id ... @defer { other: maker { title } maker { id } } } }', 4, 4, 4],
        ['{ part { id ... @defer { maker { title } ... @defer { name } } } }', 4, 4, 4],
        [
          '{ part { id ... @defer { maker { id ... @defer { top { id ... @defer { name } } } } } } }',
          4,
          4,
          4,
        ],
        ['{ part { id ... @defer { maker { top { maker { title } } } } } }', 5, 5, 5],
        ['{ part { id ... @defer { makers { title } } } }', 4, 3, 3],
        ['{ part { id ... @defer { makers { id ... @defer { title } } name } } }', 5, 4, 4],
        ['{ parts { id maker { id ... @defer { title } } } }', 3, 2, 2],
        ['{ part { id ... @defer { name } } }', 2, 2, 2],
      ])('requests each field of %s once', async (query, single, mixed, batched) => {
        const { requests, ...result } = await execute(query, merging, executors);
        const expected = await execute(query.replaceAll('@defer', ''), merging, executors);
        expect(result).toEqual({ data: expected.data });
        expect(new Set(requests).size).toBe(requests.length);
        expect(requests).toHaveLength({ single, mixed, batched }[merging]!);
      });

      it('reports the error of a deferred entity once and loads the other fields', async () => {
        const { data, errors, requests } = await execute(
          '{ part { id ... @defer { brokenMaker { title } name } } }',
          merging,
          executors,
        );
        expect(data).toEqual({ part: { id: 'p1', brokenMaker: null, name: 'Bolt' } });
        expect(errors?.map(({ message, path }) => ({ message, path }))).toEqual([
          { message: 'no maker', path: ['part', 'brokenMaker'] },
        ]);
        expect(requests).toHaveLength(3);
      });
    });

    it.each([
      ['single', 'sync', 7],
      ['single', 'async', 7],
      ['mixed', 'sync', 6],
      ['mixed', 'async', 7],
      ['batched', 'sync', 4],
      ['batched', 'async', 4],
    ])(
      'requests each field of a deferred list item once with %s merging and %s executors',
      async (merging, executors, count) => {
        const query = '{ parts { id ... @defer { maker { title } name } } }';
        const { data, errors, requests } = await execute(query, merging, executors);
        expect(errors).toBeUndefined();
        expect(data).toEqual({
          parts: [
            { id: 'p1', name: 'Bolt', maker: { title: 'Acme' } },
            { id: 'p2', name: 'Nut', maker: { title: 'Globex' } },
          ],
        });
        expect(new Set(requests).size).toBe(requests.length);
        expect(requests).toHaveLength(count);
      },
    );

    it.each(['single', 'mixed', 'batched'])(
      'resolves an alias of a field that is still loading with %s merging',
      async merging => {
        const { data, errors, requests } = await execute(
          '{ part { id price ... @defer { maker { id ... @defer { title } } other: maker { id } name } } }',
          merging,
          'async',
        );
        expect(errors).toBeUndefined();
        expect(data).toEqual({
          part: {
            id: 'p1',
            price: 5,
            name: 'Bolt',
            maker: { id: 'm1', title: 'Acme' },
            other: { id: 'm1' },
          },
        });
        expect(requests).toHaveLength(6);
      },
    );

    it.each(['sync', 'async'])('streams a list in @defer with %s executors', async executors => {
      const { data, errors, requests } = await execute(
        '{ part { id ... @defer { makers @stream(initialCount: 1) { title } } } }',
        'single',
        executors,
      );
      expect(errors).toBeUndefined();
      expect(data).toEqual({
        part: { id: 'p1', makers: [{ title: 'Acme' }, { title: 'Globex' }] },
      });
      expect(requests).toHaveLength(4);
    });
  });

  describe('cancellation', () => {
    it('stops waiting for deferred fields when the operation is aborted', async () => {
      let slowStarted = false;
      let slowFinished = false;
      const gate = createHoldGate();
      const controller = new AbortController();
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
            // Do not observe controller.signal — abort must propagate via gateway.
            slowField: async () => {
              slowStarted = true;
              await gate.hold;
              slowFinished = true;
              return 'slow';
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({ subschemas: [schema] });
      try {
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
          while (!slowStarted) {
            await setTimeout(0);
          }
          expect(slowFinished).toBe(false);
          const pendingNext = iterator.next();
          controller.abort();
          // Abort settles the pending read (resolve or reject) without releasing the gate.
          await Promise.allSettled([pendingNext]);
          expect(slowFinished).toBe(false);
        } finally {
          await iterator.return?.();
        }
      } finally {
        gate.release();
      }
    });
  });

  describe('batched entity merge', () => {
    const makers = [
      { id: 'm1', title: 'm1-title', tags: ['a', 'b', 'c'] },
      { id: 'm2', title: 'm2-title', tags: ['d', 'e'] },
      { id: 'm3', title: 'm3-title', tags: ['f'] },
    ];
    const part = {
      id: '1',
      name: 'alpha',
      makers: makers.map(({ id }) => ({ id })),
    };

    function batchedMerge(fieldName: string) {
      return {
        selectionSet: '{ id }',
        fieldName,
        key: ({ id }: { id: string }) => id,
        argsFromKeys: (ids: readonly string[]) => ({ ids }),
      };
    }

    function argsMerge(fieldName: string) {
      return {
        selectionSet: '{ id }',
        fieldName,
        args: ({ id }: { id: string }) => ({ id }),
      };
    }

    function buildGateway(mode: 'batch' | 'args', deferB = false) {
      const requestsA: string[] = [];
      const requestsB: string[] = [];
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            part: Part
            partsByIds(ids: [ID!]!): [Part]
            partById(id: ID!): Part
          }
          type Mutation {
            touch: Part
          }
          type Part {
            id: ID!
            name: String
            makers: [Maker]
          }
          type Maker {
            id: ID!
          }
        `,
        resolvers: {
          Query: {
            part: () => part,
            partsByIds: (_: unknown, { ids }: { ids: string[] }) =>
              ids.map(id => ({ ...part, id })),
            partById: (_: unknown, { id }: { id: string }) => ({ ...part, id }),
          },
          Mutation: {
            touch: () => part,
          },
        },
      });
      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            makersB(ids: [ID!]!): [Maker]
            makerB(id: ID!): Maker
          }
          type Maker {
            id: ID!
            title: String
            tags: [String]
          }
        `,
        resolvers: {
          Query: {
            makersB: (_: unknown, { ids }: { ids: string[] }) =>
              ids.map(id => makers.find(maker => maker.id === id)),
            makerB: (_: unknown, { id }: { id: string }) => makers.find(maker => maker.id === id),
          },
        },
      });
      const gateway = stitchSchemas({
        subschemas: [
          {
            schema: schemaA,
            merge: {
              Part: mode === 'batch' ? batchedMerge('partsByIds') : argsMerge('partById'),
            },
            executor: request => {
              requestsA.push(print(request.document));
              return executorFromSchema(schemaA)(request);
            },
          },
          {
            schema: schemaB,
            defer: deferB,
            merge: {
              Maker: mode === 'batch' ? batchedMerge('makersB') : argsMerge('makerB'),
            },
            executor: request => {
              requestsB.push(print(request.document));
              return executorFromSchema(schemaB)(request);
            },
          },
        ],
      });
      return { gateway, requestsA, requestsB };
    }

    async function run(gateway: ReturnType<typeof stitchSchemas>, query: string) {
      const result = await normalizedExecutor({
        schema: gateway,
        document: parse(query),
      });
      return collectIncremental(result);
    }

    it('streams a merged list field and matches the result without @stream', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { id name makers @stream(initialCount: 1) { title } } }',
      );
      expect(streamed.values[0]).toMatchObject({
        data: { part: { id: '1', name: 'alpha', makers: [{ title: 'm1-title' }] } },
        hasNext: true,
      });
      expect(streamed.values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(streamed.values)).toEqual({
        data: {
          part: {
            id: '1',
            name: 'alpha',
            makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
          },
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
      const plain = await normalizedExecutor({
        schema: gateway,
        document: parse('{ part { id name makers { title } } }'),
      });
      expect(plain).toEqual({
        data: {
          part: {
            id: '1',
            name: 'alpha',
            makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
          },
        },
      });
    });

    it('keeps args-merge @stream working', async () => {
      const { gateway, requestsB } = buildGateway('args');
      const streamed = await run(
        gateway,
        '{ part { id makers @stream(initialCount: 1, label: "makers") { title } } }',
      );
      expect(
        streamed.values.some(value => value.incremental?.some(item => item.label === 'makers')),
      ).toBe(true);
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.length).toBeGreaterThan(0);
    });

    it('streams nested lists on a merged entity', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { makers @stream(initialCount: 1) { title tags @stream(initialCount: 1) } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          makers: [
            { title: 'm1-title', tags: ['a', 'b', 'c'] },
            { title: 'm2-title', tags: ['d', 'e'] },
            { title: 'm3-title', tags: ['f'] },
          ],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list inside @defer', async () => {
      const { gateway, requestsA } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { id ... @defer { makers @stream(initialCount: 1) { title } } } }',
      );
      expect(streamed.values[0]).toMatchObject({
        data: { part: { id: '1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsA.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list from a mutation payload', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        'mutation { touch { id makers @stream(initialCount: 1) { title } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        touch: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list when the subschema forwards @defer', async () => {
      const { gateway, requestsB } = buildGateway('batch', true);
      const streamed = await run(
        gateway,
        '{ part { id makers @stream(initialCount: 1) { title } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/makersB\([^)]*\) @stream/);
    });
  });

  describe('deferred field whose name is another field alias', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
          books: [Book]
          bookById(id: ID!): Book
        }
        type Book {
          id: ID!
          kind: String
          title: String
          stock: Int
          tag(n: Int, m: Int): String
          author: Author
        }
        type Author {
          id: ID!
          name: String
          title: String
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1' }),
          books: () => [{ id: 'b1' }, { id: 'b2' }],
          bookById: (_, { id }) => ({ id }),
        },
        Book: {
          id: book => book.id,
          kind: book => `kind-${book.id}`,
          title: book => `title-${book.id}`,
          stock: () => 7,
          tag: (_, { n, m }) => `t${n ?? 0}${m == null ? '' : `-${m}`}`,
          author: book => ({ id: `a-${book.id}` }),
        },
        Author: {
          id: author => author.id,
          name: author => `name-${author.id}`,
          title: author => `title-${author.id}`,
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [schema],
    });

    async function execute(query: string) {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(query),
      });
      if (!isAsyncIterable(result)) {
        return result as ExecutionResult;
      }
      const { values } = await collectIncremental(result);
      return mergeIncrementalResults(values);
    }

    it('returns the deferred field value when a sibling alias reuses that field name', async () => {
      await expect(execute('{ book { id title: kind ... @defer { x: title } } }')).resolves.toEqual(
        {
          data: { book: { id: 'b1', title: 'kind-b1', x: 'title-b1' } },
        },
      );
    });

    it('returns the same value without the alias and without @defer', async () => {
      await expect(execute('{ book { id kind ... @defer { title } } }')).resolves.toEqual({
        data: { book: { id: 'b1', kind: 'kind-b1', title: 'title-b1' } },
      });
      await expect(execute('{ book { id title: kind x: title } }')).resolves.toEqual({
        data: { book: { id: 'b1', title: 'kind-b1', x: 'title-b1' } },
      });
      await expect(execute('{ book { id kind title } }')).resolves.toEqual({
        data: { book: { id: 'b1', kind: 'kind-b1', title: 'title-b1' } },
      });
    });

    it('keeps nested, list, and streamed deferred aliases apart', async () => {
      await expect(
        execute('{ book { author { id title: name ... @defer { x: title } } } }'),
      ).resolves.toEqual({
        data: { book: { author: { id: 'a-b1', title: 'name-a-b1', x: 'title-a-b1' } } },
      });
      await expect(
        execute('{ books { id title: kind ... @defer { x: title } } }'),
      ).resolves.toEqual({
        data: {
          books: [
            { id: 'b1', title: 'kind-b1', x: 'title-b1' },
            { id: 'b2', title: 'kind-b2', x: 'title-b2' },
          ],
        },
      });
      await expect(
        execute('{ books @stream(initialCount: 1) { id title: kind ... @defer { x: title } } }'),
      ).resolves.toEqual({
        data: {
          books: [
            { id: 'b1', title: 'kind-b1', x: 'title-b1' },
            { id: 'b2', title: 'kind-b2', x: 'title-b2' },
          ],
        },
      });
    });

    it('does not read a deferred field from an alias of a different type', async () => {
      await expect(execute('{ book { stock: id ... @defer { x: stock } } }')).resolves.toEqual({
        data: { book: { stock: 'b1', x: 7 } },
      });
    });

    it('returns the deferred field for its own arguments', async () => {
      await expect(
        execute('{ book { id tag(n: 1) ... @defer { other: tag(n: 2) } } }'),
      ).resolves.toEqual({
        data: { book: { id: 'b1', tag: 't1', other: 't2' } },
      });
      await expect(execute('{ book { id tag ... @defer { other: tag(n: 2) } } }')).resolves.toEqual(
        {
          data: { book: { id: 'b1', tag: 't0', other: 't2' } },
        },
      );
      await expect(execute('{ book { id tag(n: 1) ... @defer { other: tag } } }')).resolves.toEqual(
        {
          data: { book: { id: 'b1', tag: 't1', other: 't0' } },
        },
      );
      await expect(
        execute('{ book { id tag(n: 1, m: 2) ... @defer { other: tag(m: 2, n: 1) } } }'),
      ).resolves.toEqual({
        data: { book: { id: 'b1', tag: 't1-2', other: 't1-2' } },
      });

      const merged = stitchSchemas({
        subschemas: [
          {
            schema,
            merge: {
              Book: {
                selectionSet: '{ id }',
                fieldName: 'bookById',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });
      const result = await normalizedExecutor({
        schema: merged,
        document: parse('{ book { id tag(n: 1) ... @defer { other: tag(n: 2) } } }'),
      });
      const { values } = await collectIncremental(result);
      expect(mergeIncrementalResults(values)).toEqual({
        data: { book: { id: 'b1', tag: 't1', other: 't2' } },
      });
    });

    it('keeps a renamed deferred field apart from an alias of that new name', async () => {
      const renamed = stitchSchemas({
        subschemas: [
          {
            schema,
            transforms: [
              new RenameObjectFields((typeName, fieldName) =>
                typeName === 'Book' && fieldName === 'title' ? 'label' : fieldName,
              ),
            ],
          },
        ],
      });
      const result = await normalizedExecutor({
        schema: renamed,
        document: parse('{ book { id label: kind ... @defer { x: label } } }'),
      });
      const { values } = await collectIncremental(result);
      expect(mergeIncrementalResults(values)).toEqual({
        data: { book: { id: 'b1', label: 'kind-b1', x: 'title-b1' } },
      });
    });

    it('still resolves an aliased field from plain data keyed by the field name', async () => {
      const local = stitchSchemas({
        subschemas: [schema],
        resolvers: {
          Query: {
            book: () => ({ id: 'b1', kind: 'KIND', title: 'TITLE' }),
          },
        },
      });
      const result = await normalizedExecutor({
        schema: local,
        document: parse('{ book { shown: title } }'),
      });
      expect(result).toEqual({ data: { book: { shown: 'TITLE' } } });
    });
  });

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
});

describe('Aliases that take the name of a merge key', () => {
  const parts = [{ num: 'p1' }, { num: 'p2' }];
  const store = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        part: Part
        parts: [Part!]!
      }
      type Subscription {
        partTouched: Part
      }
      type Part {
        num: ID!
        label: String
      }
    `,
    resolvers: {
      Query: { part: () => parts[0], parts: () => parts },
      Subscription: {
        partTouched: {
          async *subscribe() {
            yield* parts.map(partTouched => ({ partTouched }));
          },
        },
      },
      Part: { label: ({ num }) => `Label ${num}` },
    },
  });
  const catalog = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        partByNum(num: ID!): Part
        partsByNum(nums: [ID!]!): [Part]!
      }
      type Part {
        num: ID!
        name: String
        cost: String
      }
    `,
    resolvers: {
      Query: {
        partByNum: (_, { num }) => ({ num }),
        partsByNum: (_, { nums }) => nums.map((num: string) => ({ num })),
      },
      Part: { name: ({ num }) => `Name ${num}`, cost: ({ num }) => `Cost ${num}` },
    },
  });

  describe.each([
    ['one by one', { fieldName: 'partByNum', args: ({ num }: any) => ({ num }) }],
    [
      'in batches',
      {
        fieldName: 'partsByNum',
        key: ({ num }: any) => num,
        argsFromKeys: (nums: readonly string[]) => ({ nums }),
      },
    ],
  ])('merged %s', (_, merge) => {
    const schema = stitchSchemas({
      subschemas: [
        store,
        { schema: catalog, merge: { Part: { selectionSet: '{ num }', ...merge } } },
      ],
    });
    async function run(query: string) {
      const result = await normalizedExecutor({ schema, document: parse(query) });
      if (!isAsyncIterable(result)) {
        throw new Error(`Expected several results, got ${inspect(result)}`);
      }
      const values: ExecutionResult[] = [];
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
      return values;
    }

    it('returns the client field in subscriptions', async () => {
      expect(await run('subscription { partTouched { num: label name } }')).toEqual([
        { data: { partTouched: { num: 'Label p1', name: 'Name p1' } } },
        { data: { partTouched: { num: 'Label p2', name: 'Name p2' } } },
      ]);
    });

    it('returns the client field next to deferred fields', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { num: label name ... @defer { cost } } }')),
      ).toEqual({ data: { part: { num: 'Label p1', name: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns a deferred alias beside a selected field', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { label ... @defer { num: name cost } } }')),
      ).toEqual({ data: { part: { label: 'Label p1', num: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns a deferred field when the client does not select the key', async () => {
      expect(mergeIncrementalResults(await run('{ part { label ... @defer { name } } }'))).toEqual({
        data: { part: { label: 'Label p1', name: 'Name p1' } },
      });
    });

    it('returns the client field when everything under the field is deferred', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { ... @defer { num: name cost } } }')),
      ).toEqual({ data: { part: { num: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns the client field of streamed items', async () => {
      expect(
        mergeIncrementalResults(
          await run('{ parts @stream(initialCount: 1) { num: label name } }'),
        ),
      ).toEqual({
        data: {
          parts: [
            { num: 'Label p1', name: 'Name p1' },
            { num: 'Label p2', name: 'Name p2' },
          ],
        },
      });
    });

    // Operations that run without a context share their loaders.
    it('returns the client field when an earlier operation stored it elsewhere', async () => {
      const part = { num: 'Name p1', cost: 'Cost p1' };
      const selection = 'part { num: name ... @defer { cost } }';
      expect(mergeIncrementalResults(await run(`{ ${selection} }`))).toEqual({ data: { part } });
      expect(
        mergeIncrementalResults(await run(`{ first: part { num: label } ${selection} }`)),
      ).toEqual({ data: { first: { num: 'Label p1' }, part } });
    });

    it('returns a deferred alias that matches the key in a subscription', async () => {
      expect(await run('subscription { partTouched { name ... @defer { num: label } } }')).toEqual([
        { data: { partTouched: { name: 'Name p1' } }, hasNext: true },
        { incremental: [{ data: { num: 'Label p1' }, path: ['partTouched'] }], hasNext: false },
        { data: { partTouched: { name: 'Name p2' } }, hasNext: true },
        { incremental: [{ data: { num: 'Label p2' }, path: ['partTouched'] }], hasNext: false },
      ]);
    });
  });

  it('keeps a subscription error when the executor omits the field', async () => {
    const base = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
        }
      `,
      resolvers: {
        Query: { part: () => parts[0] },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: parts[0] };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(base);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: base,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: { partTouched: { num: touched.num } },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('subscription { partTouched { num label name } }'),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values).toHaveLength(1);
    expect(values[0]?.data).toEqual({ partTouched: { num: 'p1', label: null, name: 'Name p1' } });
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['partTouched', 'label'] }],
    );
  });

  it('does not reuse a subscription error for the same field on another object', async () => {
    const relatedStore = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partTouched: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
          related: Part
        }
      `,
      resolvers: {
        Query: { partTouched: () => ({ num: 'p1', related: { num: 'p2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { num: 'p1', related: { num: 'p2' } } };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(relatedStore);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: relatedStore,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string; related?: { num: string } } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: {
                    partTouched: { num: touched.num, related: touched.related },
                  },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        'subscription { partTouched { num label name related { num ... @defer { label } } } }',
      ),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['partTouched', 'label'] }],
    );
    expect(mergeIncrementalResults(values).data).toEqual({
      partTouched: {
        num: 'p1',
        label: null,
        name: 'Name p1',
        related: { num: 'p2', label: 'Label p2' },
      },
    });
  });

  it('keeps an omitted-field error below an aliased subscription root', async () => {
    const relatedStore = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partTouched: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
          related: Part
        }
      `,
      resolvers: {
        Query: { partTouched: () => ({ num: 'p1', related: { num: 'p2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { num: 'p1', related: { num: 'p2' } } };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(relatedStore);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: relatedStore,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string; related?: { num: string } } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: {
                    partTouched: { num: touched.num, related: touched.related },
                  },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        'subscription { event: partTouched { num label name related { num ... @defer { label } } } }',
      ),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['event', 'label'] }],
    );
    expect(mergeIncrementalResults(values).data).toEqual({
      event: {
        num: 'p1',
        label: null,
        name: 'Name p1',
        related: { num: 'p2', label: 'Label p2' },
      },
    });
  });
});

describe('Deferred selections that depend on fragments', () => {
  it('loads a deferred field when a key is selected only under another type', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          search: Node
        }
        interface Node {
          id: ID!
        }
        type Store implements Node {
          id: ID!
          title: String
        }
        type Part implements Node {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { search: () => ({ __typename: 'Part', id: 'p1', name: 'Name p1' }) },
        Node: { __resolveType: (value: { __typename: string }) => value.__typename },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          cost: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, cost: `Cost ${id}` }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ search { ... on Store { ... on Node { id } } ... on Part { ... @defer { cost } } } }',
      ),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({ data: { search: { cost: 'Cost p1' } } });
  });

  it('passes the field path to a custom merged resolver for a deferred field', async () => {
    const paths: Array<Array<string | number>> = [];
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          id: ID!
          name: String
        }
      `,
      resolvers: { Query: { part: () => ({ id: '1', name: 'Name 1' }) } },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          other: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, other: `Other ${id}` }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ id }',
              fieldName: 'partById',
              args: ({ id }) => ({ id }),
              resolve: (originalResult, _context, info) => {
                const path: Array<string | number> = [];
                for (let node = info.path; node; node = node.prev) {
                  path.unshift(node.key);
                }
                paths.push(path);
                return { id: originalResult.id, other: path.join('.') };
              },
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ part { id ... @defer { other } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(paths).toContainEqual(['part', 'other']);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { part: { id: '1', other: 'part.other' } },
    });
  });

  it('keeps the object path when a self-referencing field is merged', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          id: ID!
          related: Part
        }
      `,
      resolvers: {
        Query: { part: () => ({ id: '1', related: { id: '2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { id: '1', related: { id: '2' } } };
            },
          },
        },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          other: String
        }
      `,
      resolvers: {
        Query: {
          partById: () => {
            throw new Error('other failed');
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ id }',
              fieldName: 'partById',
              args: ({ id }) => ({ id }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('subscription { partTouched { related { other } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'other failed', path: ['partTouched', 'related', 'other'] }],
    );
  });

  it('keeps a fragment spread under each enclosing type condition', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          search: Node
        }
        interface Node {
          id: ID!
        }
        type Store implements Node {
          id: ID!
          title: String
        }
        type Part implements Node {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { search: () => ({ __typename: 'Part', id: 'p1', name: 'Name p1' }) },
        Node: { __resolveType: (value: { __typename: string }) => value.__typename },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          cost: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, cost: `Cost ${id}` }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ search { ... on Store { ...F } ... on Part { ...F ... @defer { cost } } } } fragment F on Node { id }',
      ),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: { search: { id: 'p1', cost: 'Cost p1' } },
    });
  });

  it('returns a gateway-local alias that matches the key under @defer', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          id: ID!
          label: String
        }
      `,
      resolvers: { Query: { part: () => ({ id: '1' }) } },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, name: 'Name 1' }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
          },
        },
      ],
      resolvers: { Part: { label: () => 'Label 1' } },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ part { name ... @defer { id: label } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: { part: { name: 'Name 1', id: 'Label 1' } },
    });
  });

  it('prepares deferred fields again when the same operation gets another fragment table', async () => {
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          extra: String
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: '1' }) },
        Book: { extra: () => 'Extra' },
      },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: books, defer: true }] });
    const first = parse('{ book { ...F } } fragment F on Book { id }');
    const second = parse('{ book { ...F } } fragment F on Book { id ... @defer { extra } }');
    const operation = first.definitions.find(
      definition => definition.kind === 'OperationDefinition',
    )!;
    async function valuesOf(document: typeof first) {
      const result = await normalizedExecutor({ schema, document });
      if (!isAsyncIterable(result)) {
        return [result as ExecutionResult];
      }
      const values: ExecutionResult[] = [];
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
      return values;
    }
    expect(await valuesOf(first)).toEqual([{ data: { book: { id: '1' } } }]);
    expect(
      mergeIncrementalResults(
        await valuesOf({
          ...second,
          definitions: [
            operation,
            ...second.definitions.filter(definition => definition.kind !== 'OperationDefinition'),
          ],
        }),
      ),
    ).toEqual({ data: { book: { id: '1', extra: 'Extra' } } });
  });

  it('keeps a client alias apart from the key when the same operation gets another fragment table', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          num: ID!
          label: String
        }
      `,
      resolvers: {
        Query: { part: () => ({ num: 'p1' }) },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partByNum(num: ID!): Part
        }
        type Part {
          num: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { partByNum: (_, { num }) => ({ num, name: `Name ${num}` }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: store, defer: true },
        {
          schema: catalog,
          merge: {
            Part: { selectionSet: '{ num }', fieldName: 'partByNum', args: ({ num }) => ({ num }) },
          },
        },
      ],
    });
    const first = parse('{ part { ... @defer { ...F } } } fragment F on Part { name }');
    const second = parse('{ part { ... @defer { ...F } } } fragment F on Part { num: label }');
    const operation = first.definitions.find(
      definition => definition.kind === 'OperationDefinition',
    )!;
    async function valuesOf(document: typeof first) {
      const result = await normalizedExecutor({ schema, document });
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      return values;
    }
    await valuesOf(first);
    expect(
      mergeIncrementalResults(
        await valuesOf({
          ...second,
          definitions: [
            operation,
            ...second.definitions.filter(definition => definition.kind !== 'OperationDefinition'),
          ],
        }),
      ),
    ).toEqual({ data: { part: { num: 'Label p1' } } });
  });

  it('expands repeated sibling fragment spreads once', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              part: Part
            }
            type Part {
              id: ID!
              name: String
            }
          `,
          resolvers: { Query: { part: () => ({ id: '1', name: 'n' }) } },
        }),
      ],
    });
    const fragments = ['fragment F0 on Part { id }'];
    for (let i = 1; i <= 22; i++) {
      fragments.push(`fragment F${i} on Part { ...F${i - 1} ...F${i - 1} }`);
    }
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(`{ part { ...F22 ... @defer { name } } } ${fragments.join('\n')}`),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(mergeIncrementalResults(values)).toEqual({ data: { part: { id: '1', name: 'n' } } });
  });

  it('stops a cyclic fragment walk under defer', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              part: Part
            }
            type Part {
              id: ID!
              name: String
            }
          `,
          resolvers: { Query: { part: () => ({ id: '1', name: 'n' }) } },
        }),
      ],
    });
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ part { ...A ... @defer { name } } } fragment A on Part { ...B id } fragment B on Part { ...A }',
      ),
    });
    expect(Date.now() - started).toBeLessThan(1500);
    const values: ExecutionResult[] = [];
    if (isAsyncIterable(result)) {
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
    } else {
      values.push(result as ExecutionResult);
    }
    expect(JSON.stringify(values)).not.toContain('Maximum call stack size exceeded');
    expect(mergeIncrementalResults(values).data).toEqual({ part: { id: '1', name: 'n' } });
  });

  it('expands alternating fragment spreads once under defer', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              node: Node
            }
            interface Node {
              id: ID!
            }
            type Part implements Node {
              id: ID!
              name: String
            }
          `,
          resolvers: {
            Query: { node: () => ({ __typename: 'Part', id: '1', name: 'n' }) },
            Node: { __resolveType: () => 'Part' },
          },
        }),
      ],
    });
    const fragments = ['fragment F0 on Node { id }'];
    for (let i = 1; i <= 16; i++) {
      const on = i % 2 === 0 ? 'Node' : 'Part';
      fragments.push(`fragment F${i} on ${on} { ...F${i - 1} ...F${i - 1} }`);
    }
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(`{ node { ...F16 ... @defer { id } } } ${fragments.join('\n')}`),
    });
    const values: ExecutionResult[] = [];
    if (isAsyncIterable(result)) {
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
    } else {
      values.push(result as ExecutionResult);
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(mergeIncrementalResults(values)).toEqual({ data: { node: { id: '1' } } });
  });
});
