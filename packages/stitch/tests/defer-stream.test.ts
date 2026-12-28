import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { buildSchema, parse, print, printSchema, type GraphQLSchema } from 'graphql';
import _ from 'lodash';
import type { SubschemaConfig } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { asArray, isAsyncIterable, mergeDeep, type ExecutionResult } from '@graphql-tools/utils';
import { wrapSchema } from '@graphql-tools/wrap';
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
      `,
      resolvers: {
        Query: {
          part: () => parts[0],
          other: () => parts[1],
          parts: () => [parts[0], null, parts[1]],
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
          makersByIds(ids: [ID!]!): [Maker]
        }
        type Part {
          id: ID!
          price: Int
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
          makersByIds: (_root, { ids }) => ids.map((id: string) => ({ id, title: `Title ${id}` })),
        },
        Part: {
          stock: () => {
            throw new Error('no stock');
          },
        },
      },
    });

    function createGateway({
      batch = false,
      local = false,
      keyed = true,
      partsKeys = { Part: 'partsByIds' } as Record<string, string>,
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
            ? _.mapValues(keys, fieldName => ({
                selectionSet: '{ id }',
                fieldName,
                key: ({ id }) => id,
                argsFromKeys: ids => ({ ids }),
              }))
            : undefined,
        };
      };
      const schema = stitchSchemas({
        subschemas: [
          subschema(partsSchema, partsKeys),
          ...(keyed
            ? [subschema(pricesSchema, { Part: 'pricesByIds', Maker: 'makersByIds' })]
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
      'skipped fields': '{ part { nick @skip(if: true) ... @defer { name } } }',
      'streamed list': '{ parts @stream(initialCount: 1) { ... @defer { name } } }',
    };
    const otherSubgraphQueries = {
      'field of another subgraph without the key': '{ part { nick ... @defer { price } } }',
      'subscription with a deferred object of both subgraphs':
        'subscription { touched { ... @defer { maker { title } } } }',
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

    // Subscription events do not load fields of another subschema later, so these must not succeed
    // without the data.
    it.each([
      'subscription { touched { ... @defer { price } } }',
      'subscription { touched { ... @defer { name price } } }',
      'subscription { touched { ... @defer { name } ... @defer { price } } }',
      'subscription { touched { ...F ... @defer { price } } } fragment F on Part { ... @defer { name } }',
    ])('fails when a field of another subgraph cannot be loaded: %s', async query => {
      const { schema } = createGateway();
      const { data, messages } = await execute(schema, query);
      expect(data).toBeUndefined();
      expect(messages).toHaveLength(1);
    });

    it('does not change requests that already have the key', async () => {
      const { schema, requests } = createGateway();
      await execute(schema, '{ part { id ... @defer { name } } }');
      expect(requests).toEqual([
        '{ part { id } }',
        'query ($ids: [ID!]!) { partsByIds(ids: $ids) { name } }',
      ]);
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
