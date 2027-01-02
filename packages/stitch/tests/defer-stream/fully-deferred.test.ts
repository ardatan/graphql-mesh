import { buildSchema, parse, print, printSchema, type GraphQLSchema } from 'graphql';
import _ from 'lodash';
import type { SubschemaConfig } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { stitchSchemas } from '../../src/index.js';
import { mergeIncrementalResults } from './helpers.js';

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
    'nested object of a type without keys': '{ store { city address { ... @defer { street } } } }',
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
    ['{ part { id name ... @defer { nick price } } }', '{ part { __typename id name } }'],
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
    expect(requests[0]).toBe('subscription { touched { __typename id } }');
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
      '{ parts { __typename id } }',
      'query ($ids: [ID!]!) { partsByIds(ids: $ids) { name } }',
      'query ($ids: [ID!]!) { pricesByIds(ids: $ids) { price } }',
    ]);
  });
});
