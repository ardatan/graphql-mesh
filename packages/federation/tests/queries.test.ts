import { readFileSync } from 'fs';
import { join } from 'path';
import { parse, print, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { execute, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';

it('should not do a fragment spread on a union', () => {
  const queries: string[] = [];

  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: readFileSync(join(__dirname, 'fixtures', 'supergraphs', 'c.graphql'), 'utf8'),
    onSubschemaConfig(subschemaConfig) {
      subschemaConfig.executor = function executor(request) {
        queries.push(print(request.document));
        return {};
      };
    },
  });

  execute({
    schema,
    document: parse(/* GraphQL */ `
      {
        fooBar {
          ... on Foo {
            name
          }
          ... on Bar {
            name
          }
        }
        mustFooBar {
          ... on Foo {
            name
          }
          ... on Bar {
            name
          }
        }
      }
    `),
  });

  expect(queries).toHaveLength(1);
  expect(queries[0]).toMatchInlineSnapshot(`
    "{
      fooBar {
        __typename
        ... on Foo {
          name
        }
        ... on Bar {
          name
        }
      }
      mustFooBar {
        __typename
        ... on Foo {
          name
        }
        ... on Bar {
          name
        }
      }
    }"
  `);
});

describe('a field selected more than once with different conditions', () => {
  const catalogTypeDefs = /* GraphQL */ `
    extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
    type Query {
      product: Product
    }
    type Product @key(fields: "id") {
      id: ID!
      name: String
      warehouse: Warehouse
    }
    type Warehouse @key(fields: "code") {
      code: ID!
      city: String
      manager: Person
      size: Size
    }
    type Size {
      w: Int
      h: Int
    }
    type Person @key(fields: "id") {
      id: ID!
      name: String
    }
  `;
  const logisticsTypeDefs = /* GraphQL */ `
    extend schema
      @link(
        url: "https://specs.apollo.dev/federation/v2.3"
        import: ["@key", "@external", "@requires"]
      )
    type Query {
      logisticsVersion: String
    }
    type Warehouse @key(fields: "code") {
      code: ID!
      zone: String
      capacity: Int
      size: Size @external
      label: String @requires(fields: "size { w h }")
    }
    type Size {
      w: Int @external
      h: Int @external
    }
  `;
  const manager = { id: 'm1', name: 'Ada' };
  const warehouse = { code: 'w1', city: 'Izmir', manager, size: { w: 2, h: 3 } };
  const catalog = buildSubgraphSchema([
    {
      typeDefs: parse(catalogTypeDefs),
      resolvers: { Query: { product: () => ({ id: 'p1', name: 'Desk', warehouse }) } },
    },
  ]);
  const logistics = buildSubgraphSchema([
    {
      typeDefs: parse(logisticsTypeDefs),
      resolvers: {
        Warehouse: {
          __resolveReference({ code, size }: { code?: string; size?: { w?: number; h?: number } }) {
            if (code !== 'w1') {
              throw new Error(`Unexpected key ${code}`);
            }
            return { code, size, zone: 'A', capacity: 7 };
          },
          label: ({ size }: { size?: { w?: number; h?: number } }) =>
            size?.w && size?.h ? `Depot ${size.w * size.h}` : null,
        },
      },
    },
  ]);
  const singleSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        product: Product
      }
      type Product {
        id: ID!
        name: String
        warehouse: Warehouse
      }
      type Warehouse {
        code: ID!
        city: String
        manager: Person
        zone: String
        capacity: Int
        label: String
        size: Size
      }
      type Size {
        w: Int
        h: Int
      }
      type Person {
        id: ID!
        name: String
      }
    `,
    resolvers: {
      Query: {
        product: () => ({
          id: 'p1',
          name: 'Desk',
          warehouse: { ...warehouse, zone: 'A', capacity: 7, label: 'Depot 6' },
        }),
      },
    },
  });
  let schema: GraphQLSchema;
  let requests: string[];
  beforeAll(async () => {
    schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { catalog, logistics },
      onSubgraphExecute(subgraph) {
        requests.push(subgraph);
      },
    });
  });

  async function expectSameAsSingleSchema(selections: string, variables: string[]) {
    const document = parse(/* GraphQL */ `
      query (${variables.map(name => `$${name}: Boolean!`).join(', ')}) {
        product { ${selections} }
      }
    `);
    const requestsByValues: Record<string, string[]> = {};
    for (let bits = 0; bits < 1 << variables.length; bits++) {
      const variableValues = Object.fromEntries(
        variables.map((name, index) => [name, Boolean(bits & (1 << index))]),
      );
      requests = [];
      const result = await normalizedExecutor({ schema, document, variableValues });
      expect({ variableValues, result }).toEqual({
        variableValues,
        result: await normalizedExecutor({ schema: singleSchema, document, variableValues }),
      });
      requestsByValues[Object.values(variableValues).join()] = requests;
    }
    return requestsByValues;
  }

  it.each([
    ['a gated fragment after', 'warehouse { city } ... { warehouse @include(if: $a) { code } }'],
    ['a gated fragment before', '... { warehouse @include(if: $a) { code } } warehouse { city }'],
    ['@skip on the fragment', 'warehouse { city } ... @skip(if: $a) { warehouse { code } }'],
    ['a leaf', 'name ... @include(if: $a) { name }'],
  ])('keeps the plain field with %s', async (_name, selections) => {
    const requestsByValues = await expectSameAsSingleSchema(selections, ['a']);
    expect(requestsByValues).toEqual({ false: ['catalog'], true: ['catalog'] });
  });

  it('keeps a leaf that is selected by opposite conditions', async () => {
    await expectSameAsSingleSchema('name @include(if: $a) ... @skip(if: $a) { name }', ['a']);
  });

  it('keeps what another subgraph resolves below the plain field', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      'warehouse { code } warehouse @include(if: $a) { city } warehouse { zone }',
      ['a'],
    );
    expect(requestsByValues).toEqual({
      false: ['catalog', 'logistics'],
      true: ['catalog', 'logistics'],
    });
  });

  it.each([
    ['before', 'warehouse @skip(if: $a) { zone } warehouse { code }'],
    ['after', 'warehouse { code } warehouse @skip(if: $a) { zone }'],
  ])('keeps the plain field with a skipped field %s it', async (_name, selections) => {
    const requestsByValues = await expectSameAsSingleSchema(selections, ['a']);
    expect(requestsByValues).toEqual({ false: ['catalog', 'logistics'], true: ['catalog'] });
  });

  it('keeps a nested object below the plain field', async () => {
    await expectSameAsSingleSchema(
      '... @include(if: $a) { warehouse { zone } } warehouse { manager { name } }',
      ['a'],
    );
  });

  it('loads the parts of one entity with one request', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      'warehouse { zone } ... @include(if: $a) { warehouse { capacity } }',
      ['a'],
    );
    expect(requestsByValues).toEqual({
      false: ['catalog', 'logistics'],
      true: ['catalog', 'logistics'],
    });
  });

  it('keeps the condition of a part in a typed fragment', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      'warehouse { code } ... on Product @skip(if: $a) { warehouse { zone } }',
      ['a'],
    );
    expect(requestsByValues).toEqual({ false: ['catalog', 'logistics'], true: ['catalog'] });
  });

  it('loads what a required field needs in the first request', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      'warehouse { zone } warehouse @include(if: $a) { label }',
      ['a'],
    );
    expect(requestsByValues).toEqual({
      false: ['catalog', 'logistics'],
      true: ['catalog', 'logistics'],
    });
  });

  it('does not load an entity for a part that is not selected', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      '... @skip(if: $a) { warehouse { city } } ... @include(if: $a) { warehouse { zone } }',
      ['a'],
    );
    expect(requestsByValues).toEqual({
      false: ['catalog'],
      true: ['catalog', 'logistics'],
    });
  });

  it('loads what is left below a field with two conditions', async () => {
    const requestsByValues = await expectSameAsSingleSchema(
      'warehouse @include(if: $a) { city } ... @include(if: $b) { warehouse @include(if: $a) { zone } }',
      ['a', 'b'],
    );
    expect(requestsByValues).toEqual({
      'false,false': ['catalog'],
      'true,false': ['catalog'],
      'false,true': ['catalog'],
      'true,true': ['catalog', 'logistics'],
    });
  });

  it('keeps two independent conditions apart', async () => {
    await expectSameAsSingleSchema(
      'warehouse @include(if: $a) { city zone } ... @include(if: $b) { warehouse { code capacity } }',
      ['a', 'b'],
    );
  });
});
