import { parse, print, validate } from 'graphql';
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

/** `title` and `label` need different fields of `maker`, which only `social` can resolve. */
function itemsRequiringMaker() {
  const catalogType = (name: string) => /* GraphQL */ `
    type ${name} implements Item @key(fields: "id") {
      id: ID!
      maker: Maker @external
      title: String @requires(fields: "maker { name }")
      label: String @requires(fields: "maker { code }")
      nameOfOrigin: String @requires(fields: "maker { origin { name } }")
      codeOfOrigin: String @requires(fields: "maker { origin { code } }")
    }
  `;
  const maker = ({ id }: { id: string }) => ({
    name: `name ${id}`,
    code: `code ${id}`,
    origin: { name: `origin name ${id}`, code: `origin code ${id}` },
  });
  const catalogResolvers = {
    title: (parent: any) => parent.maker.name,
    label: (parent: any) => parent.maker.code,
    nameOfOrigin: (parent: any) => parent.maker.origin.name,
    codeOfOrigin: (parent: any) => parent.maker.origin.code,
  };
  return {
    accounts: interfaceItems().accounts,
    social: {
      typeDefs: /* GraphQL */ `
        type Query {
          item: Item
          reviews: [Review]
        }
        type Review {
          item: Item
        }
        type Origin {
          name: String
          code: String
        }
        type Maker {
          name: String
          code: String
          origin: Origin
        }
        interface Item {
          id: ID!
        }
        type Book implements Item @key(fields: "id") {
          id: ID!
          maker: Maker
        }
        type Toy implements Item @key(fields: "id") {
          id: ID!
          maker: Maker
        }
        type User @key(fields: "id") {
          id: ID!
          item: Item
          items: [Item]
          book: Book
        }
      `,
      resolvers: {
        Query: { item: () => book, reviews: () => [{ item: book }, { item: toy }] },
        Book: { maker },
        Toy: { maker },
        User: { item: () => book, items: () => [book, toy], book: () => book },
      },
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
        type Origin {
          name: String @external
          code: String @external
        }
        type Maker {
          name: String @external
          code: String @external
          origin: Origin @external
        }
        interface Item {
          id: ID!
          title: String
          label: String
          nameOfOrigin: String
          codeOfOrigin: String
        }
        ${catalogType('Book')}
        ${catalogType('Toy')}
      `,
      resolvers: { Book: catalogResolvers, Toy: catalogResolvers },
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
        const [invalid] = validate(schemas[name]!, parse(print(request.document)));
        if (invalid) {
          throw invalid;
        }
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

  const onOff = [
    { a: true, b: true },
    { a: true, b: false },
    { a: false, b: true },
    { a: false, b: false },
  ];

  it.each(
    [
      {
        query: `query ($a: Boolean!, $b: Boolean!) {
          me { item { ... on Item @include(if: $a) { title @include(if: $b) } } }
        }`,
        includes: (a: boolean, b: boolean) => a && b,
      },
      {
        query: `query ($a: Boolean!, $b: Boolean!) {
          me { item { ... on Item @skip(if: $a) { title @skip(if: $b) } } }
        }`,
        includes: (a: boolean, b: boolean) => !a && !b,
      },
      {
        query: `query ($a: Boolean!, $b: Boolean!) {
          me { item { ... @include(if: $a) { ... on Item @skip(if: $b) { title @include(if: $a) } } } }
        }`,
        includes: (a: boolean, b: boolean) => a && !b,
      },
    ].flatMap(testCase => onOff.map(variables => ({ ...testCase, ...variables }))),
  )(
    'combines repeated conditions with a: $a and b: $b in $query',
    async ({ query, includes, a, b }) => {
      const included = includes(a, b);
      const plain = await run(interfaceItems(), query, { a, b });
      expect(plain).toEqual({
        result: { data: { me: { item: included ? { title: 'title of b1' } : {} } } },
        fetches: included ? nested : ['accounts', 'social'],
      });
      const required = await run(itemsRequiringMaker(), query, { a, b });
      expect(required.result).toEqual({
        data: { me: { item: included ? { title: 'name b1' } : {} } },
      });
    },
  );

  it.each(onOff)(
    'combines repeated conditions below a root field with a: $a and b: $b',
    async ({ a, b }) => {
      const { result } = await run(
        interfaceItems(),
        `query ($a: Boolean!, $b: Boolean!) {
          me { id ... @include(if: $a) { item @include(if: $b) { id } } }
        }`,
        { a, b },
      );
      expect(result).toEqual({
        data: { me: { id: 'u1', ...(a && b ? { item: { id: 'b1' } } : {}) } },
      });
    },
  );

  const bookLabels = { title: 'name b1', label: 'code b1' };
  const toyLabels = { title: 'name t1', label: 'code t1' };

  it.each([
    {
      name: 'an interface field',
      query: '{ me { item { title label } } }',
      data: { me: { item: bookLabels } },
      fetches: nested,
    },
    {
      name: 'a list',
      query: '{ me { items { title label } } }',
      data: { me: { items: [bookLabels, toyLabels] } },
      fetches: nested,
    },
    {
      name: 'a list below a root field',
      query: '{ reviews { item { title label } } }',
      data: { reviews: [{ item: bookLabels }, { item: toyLabels }] },
      fetches: root,
    },
    {
      name: 'a root field',
      query: '{ item { title label } }',
      data: { item: bookLabels },
      fetches: root,
    },
    {
      name: 'an object type',
      query: '{ me { book { title label } } }',
      data: { me: { book: bookLabels } },
      fetches: nested,
    },
    {
      name: 'a deeper requirement',
      query: '{ me { item { nameOfOrigin codeOfOrigin } } }',
      data: { me: { item: { nameOfOrigin: 'origin name b1', codeOfOrigin: 'origin code b1' } } },
      fetches: nested,
    },
    {
      name: 'fields with the same condition',
      query: `query ($a: Boolean = true) {
        me { item { title @include(if: $a) label @include(if: $a) } }
      }`,
      data: { me: { item: bookLabels } },
      fetches: nested,
    },
    {
      name: 'a field with a condition next to one without',
      query: 'query ($a: Boolean = true) { me { item { title label @include(if: $a) } } }',
      data: { me: { item: bookLabels } },
      fetches: nested,
    },
  ])(
    'gets different parts of a composite requirement in one request for $name',
    async ({ query, data, fetches }) => {
      expect(await run(itemsRequiringMaker(), query)).toEqual({ result: { data }, fetches });
    },
  );
});

describe('a composite key of a nested entity inside a fragment', () => {
  const keys = '@key(fields: "warehouse { code country }") @key(fields: "id")';
  const warehouse = /* GraphQL */ `
    type Warehouse {
      code: ID!
      country: ID!
    }
  `;
  const subgraphs: Subgraphs = {
    catalog: {
      typeDefs: /* GraphQL */ `
        type Query {
          product: Product
        }
        type Product @key(fields: "id") {
          id: ID!
        }
      `,
      resolvers: { Query: { product: () => ({ id: 'p1' }) } },
    },
    stock: {
      typeDefs: /* GraphQL */ `
        type Product @key(fields: "id") {
          id: ID!
          store: Store
        }
        type Store @key(fields: "id") {
          id: ID!
          shelf: Shelf
        }
        type Shelf ${keys} {
          id: ID!
          warehouse: Warehouse!
        }
        ${warehouse}
      `,
      resolvers: {
        Product: {
          store: () => ({
            id: 'st1',
            shelf: { id: 's1', warehouse: { code: 'w1', country: 'tr' } },
          }),
        },
      },
    },
    shelves: {
      typeDefs: /* GraphQL */ `
        type Store @key(fields: "id") {
          id: ID!
        }
        type Shelf ${keys} {
          id: ID!
          warehouse: Warehouse!
          name: String
        }
        ${warehouse}
      `,
      resolvers: {
        Shelf: {
          name: ({ warehouse: { code, country } }: any) => `${code} in ${country}`,
        },
      },
    },
  };

  it.each([
    ['an inline fragment', '... on Shelf { warehouse { code } }', ''],
    ['a named fragment', '...Code', 'fragment Code on Shelf { warehouse { code } }'],
  ])('gets the rest of the key when the field is inside %s', async (_, spread, defs) => {
    const { result } = await run(
      subgraphs,
      `{ product { store { shelf { name ${spread} } } } } ${defs}`,
    );
    expect(result).toEqual({
      data: { product: { store: { shelf: { name: 'w1 in tr', warehouse: { code: 'w1' } } } } },
    });
  });

  it.each([
    ['the field itself', 'warehouse { code country: code }', ''],
    ['an inline fragment', '... on Shelf { warehouse { code country: code } }', ''],
    ['a named fragment', '...Code', 'fragment Code on Shelf { warehouse { code country: code } }'],
    [
      'a gated fragment',
      '... on Shelf { warehouse { code } } ... on Shelf @include(if: true) { warehouse { country: code } }',
      '',
    ],
  ])('keeps a client alias that takes a key name inside %s', async (_, spread, defs) => {
    const { result } = await run(
      subgraphs,
      `{ product { store { shelf { name ${spread} } } } } ${defs}`,
    );
    expect(result).toEqual({
      data: {
        product: {
          store: { shelf: { name: 'w1 in tr', warehouse: { code: 'w1', country: 'w1' } } },
        },
      },
    });
  });
});
