import { parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { composeLocalSchemasWithApollo } from './helpers/composeLocalSchemasWithApollo';

const book = { __typename: 'Book', id: 'b1' };
const toy = { __typename: 'Toy', id: 't1' };
const byId = (prefix: string) => (parent: { id: string }) => `${prefix} ${parent.id}`;

/** `social` returns the items. Only `catalog` has the interface field `title`. */
function interfaceItems({ interfaceId = true, toyKey = 'id' } = {}) {
  const idField = interfaceId ? 'id: ID!' : '';
  const toyFields = toyKey === 'id' ? 'id: ID!' : `id: ID! ${toyKey}: ID!`;
  return {
    accounts: {
      typeDefs: /* GraphQL */ `
        type Query {
          me: User
        }
        type User @key(fields: "id") {
          id: ID!
        }
      `,
      resolvers: { Query: { me: () => ({ id: 'u1' }) } },
    },
    social: {
      typeDefs: /* GraphQL */ `
        type Query {
          item: Item
          items: [Item]
          reviews: [Review]
        }
        type Review {
          id: ID!
          item: Item
        }
        union Hit = Book | Toy | Note
        type Note {
          text: String
        }
        interface Item {
          kind: String
          ${idField}
        }
        type Book implements Item @key(fields: "id") {
          id: ID!
          kind: String
        }
        type Toy implements Item @key(fields: "${toyKey}") {
          ${toyFields}
          kind: String
        }
        type User @key(fields: "id") {
          id: ID!
          item: Item
          items: [Item]
          hits: [Hit]
        }
      `,
      resolvers: {
        Query: {
          item: () => book,
          items: () => [book, { ...toy, code: 'c1' }],
          reviews: () => [
            { id: 'r1', item: book },
            { id: 'r2', item: toy },
          ],
        },
        Book: { kind: () => 'book' },
        Toy: { kind: () => 'toy' },
        User: {
          item: () => book,
          items: () => [book, { ...toy, code: 'c1' }],
          hits: () => [book, { __typename: 'Note', text: 'note' }, toy],
        },
      },
    },
    catalog: {
      typeDefs: /* GraphQL */ `
        type Query {
          catalogVersion: String
        }
        interface Item {
          title: String
          ${idField}
        }
        type Book implements Item @key(fields: "id") {
          id: ID!
          title: String
        }
        type Toy implements Item @key(fields: "${toyKey}") {
          ${toyKey}: ID!
          ${interfaceId && toyKey !== 'id' ? 'id: ID! @external' : ''}
          title: String
        }
      `,
      resolvers: {
        Book: { title: byId('title of') },
        Toy: {
          title: (parent: Record<string, string>) => `title of ${parent[toyKey]}`,
        },
      },
    },
  };
}

type Subgraphs = Record<string, { typeDefs: string; resolvers: any }>;

async function run(subgraphs: Subgraphs, query: string, variableValues?: Record<string, unknown>) {
  const schemas = Object.fromEntries(
    Object.entries(subgraphs).map(([name, { typeDefs, resolvers }]) => [
      name,
      buildSubgraphSchema([{ typeDefs: parse(typeDefs), resolvers }]),
    ]),
  );
  const fetches: string[] = [];
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: await composeLocalSchemasWithApollo(
      Object.entries(schemas).map(([name, schema]) => ({ name, schema })),
    ),
    onSubschemaConfig(subschemaConfig) {
      const name = subschemaConfig.name.toLowerCase();
      const executor = createDefaultExecutor(schemas[name]!);
      subschemaConfig.executor = request => {
        fetches.push(name);
        return executor(request);
      };
    },
  });
  const result = await normalizedExecutor({ schema, document: parse(query), variableValues });
  return { result, fetches };
}

describe('interface fields that only another subgraph has', () => {
  const nested = ['accounts', 'social', 'catalog'];
  const root = ['social', 'catalog'];

  it.each([
    {
      name: 'under an entity',
      query: '{ me { item { title } } }',
      data: { me: { item: { title: 'title of b1' } } },
      fetches: nested,
    },
    {
      name: 'in a list under an entity',
      query: '{ me { items { title } } }',
      data: { me: { items: [{ title: 'title of b1' }, { title: 'title of t1' }] } },
      fetches: nested,
    },
    {
      name: 'below a root field',
      query: '{ reviews { item { title } } }',
      data: { reviews: [{ item: { title: 'title of b1' } }, { item: { title: 'title of t1' } }] },
      fetches: root,
    },
    {
      name: 'when only one implementing type selects the key',
      query: '{ me { items { title ... on Toy { id } } } }',
      data: { me: { items: [{ title: 'title of b1' }, { title: 'title of t1', id: 't1' }] } },
      fetches: nested,
    },
    {
      name: 'when the key is selected under an alias',
      query: '{ me { item { key: id title } } }',
      data: { me: { item: { key: 'b1', title: 'title of b1' } } },
      fetches: nested,
    },
    {
      name: 'when the key is selected under an alias on a root field',
      query: '{ items { key: id title } }',
      data: {
        items: [
          { key: 'b1', title: 'title of b1' },
          { key: 't1', title: 'title of t1' },
        ],
      },
      fetches: root,
    },
    {
      name: 'when another field takes the response name of the key',
      query: '{ me { item { id: title } } }',
      data: { me: { item: { id: 'title of b1' } } },
      fetches: nested,
    },
    {
      name: 'when __typename takes the response name of the key on a root field',
      query: '{ item { id: __typename title } }',
      data: { item: { id: 'Book', title: 'title of b1' } },
      fetches: root,
    },
    {
      name: 'when the same field is selected twice with different selections',
      query: '{ me { a: item { title } b: item { id title } } }',
      data: { me: { a: { title: 'title of b1' }, b: { id: 'b1', title: 'title of b1' } } },
      fetches: nested,
    },
    {
      name: 'through an interface fragment on a union',
      query: '{ me { hits { ... on Item { title } ... on Note { text } } } }',
      data: {
        me: { hits: [{ title: 'title of b1' }, { text: 'note' }, { title: 'title of t1' }] },
      },
      fetches: nested,
    },
  ])('resolves $name', async ({ query, data, fetches }) => {
    const actual = await run(interfaceItems(), query);
    expect(actual).toEqual({ result: { data }, fetches });
  });

  it('resolves when the interface does not have the key', async () => {
    const actual = await run(
      interfaceItems({ interfaceId: false }),
      '{ me { items { kind title } } }',
    );
    expect(actual).toEqual({
      result: {
        data: {
          me: {
            items: [
              { kind: 'book', title: 'title of b1' },
              { kind: 'toy', title: 'title of t1' },
            ],
          },
        },
      },
      fetches: nested,
    });
  });

  it('resolves when the implementing types have different keys', async () => {
    const actual = await run(
      interfaceItems({ interfaceId: false, toyKey: 'code' }),
      '{ me { items { title } } }',
    );
    expect(actual).toEqual({
      result: { data: { me: { items: [{ title: 'title of b1' }, { title: 'title of c1' }] } } },
      fetches: nested,
    });
  });

  it('asks each subgraph only for the parts of a composite requirement that it has', async () => {
    const subgraphs: Subgraphs = {
      ...interfaceItems(),
      social: {
        typeDefs: /* GraphQL */ `
          type Query {
            socialVersion: String
          }
          type Maker {
            name: String
          }
          interface Item {
            id: ID!
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            maker: Maker
          }
          type User @key(fields: "id") {
            id: ID!
            item: Item
          }
        `,
        resolvers: { User: { item: () => book }, Book: { maker: () => ({ name: 'maker' }) } },
      },
      makers: {
        typeDefs: /* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          type Query {
            makersVersion: String
          }
          type Maker {
            code: ID @shareable
          }
          type Book @key(fields: "id") {
            id: ID!
            maker: Maker @shareable
          }
        `,
        resolvers: { Book: { maker: () => ({ code: 'm1' }) } },
      },
      catalog: {
        typeDefs: /* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          type Query {
            catalogVersion: String
          }
          type Maker {
            code: ID @external
          }
          interface Item {
            id: ID!
            title: String
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            maker: Maker @external
            title: String @requires(fields: "maker { code }")
          }
        `,
        resolvers: {
          Book: { title: (parent: any) => `title of ${parent.id} by ${parent.maker.code}` },
        },
      },
    };
    const actual = await run(subgraphs, '{ me { item { title } } }');
    expect(actual).toEqual({
      result: { data: { me: { item: { title: 'title of b1 by m1' } } } },
      fetches: ['accounts', 'social', 'makers', 'catalog'],
    });
  });

  it.each([
    { query: 'query ($on: Boolean!) { items { id @include(if: $on) title } }', path: 'root' },
    {
      query: 'query ($on: Boolean!) { items { ... @include(if: $on) { id } title } }',
      path: 'root',
    },
    { query: 'query ($on: Boolean!) { me { items { id @include(if: $on) title } } }', path: 'me' },
  ])('resolves when the client excludes the key: $query', async ({ query, path }) => {
    const items = [{ title: 'title of b1' }, { title: 'title of t1' }];
    const { result, fetches } = await run(interfaceItems(), query, { on: false });
    expect(result).toEqual({ data: path === 'me' ? { me: { items } } : { items } });
    expect(fetches).toEqual(path === 'me' ? nested : root);
  });

  it.each([
    'query ($on: Boolean!) { me { item { title @include(if: $on) } } }',
    'query ($on: Boolean!) { me { item { ... on Item @include(if: $on) { title } } } }',
  ])('fetches only when the client includes the field: %s', async query => {
    const included = await run(interfaceItems(), query, { on: true });
    expect(included).toEqual({
      result: { data: { me: { item: { title: 'title of b1' } } } },
      fetches: nested,
    });
    const excluded = await run(interfaceItems(), query, { on: false });
    expect(excluded).toEqual({
      result: { data: { me: { item: {} } } },
      fetches: ['accounts', 'social'],
    });
  });
});
