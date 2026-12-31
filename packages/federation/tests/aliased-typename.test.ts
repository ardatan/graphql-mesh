import { parse, print, type ExecutionResult, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { composeLocalSchemasWithApollo } from './helpers';

describe('Aliased __typename', () => {
  const readings = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          reading: Reading
        }

        type Reading {
          site: Site!
        }

        type Site @key(fields: "id") {
          id: ID!
        }
      `),
      resolvers: {
        Query: {
          reading: () => ({ site: { id: 's1' } }),
        },
      },
    },
  ]);
  const sites = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Site @key(fields: "id") {
          id: ID!
          name: String!
        }
      `),
      resolvers: {
        Site: {
          __resolveReference: (reference: { id: string }) => ({
            id: reference.id,
            name: `Site ${reference.id}`,
          }),
        },
      },
    },
  ]);
  let supergraph: GraphQLSchema;
  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'readings', schema: readings },
      { name: 'sites', schema: sites },
    ]);
    supergraph = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        if (subschemaConfig.name === 'READINGS') {
          subschemaConfig.executor = createDefaultExecutor(readings);
        } else if (subschemaConfig.name === 'SITES') {
          subschemaConfig.executor = createDefaultExecutor(sites);
        } else {
          throw new Error(`Unknown subgraph: ${subschemaConfig.name}`);
        }
      },
    });
  });
  it('resolves entity fields from another subgraph when the parent selects an aliased __typename', async () => {
    const result = await normalizedExecutor({
      schema: supergraph,
      document: parse(/* GraphQL */ `
        query {
          reading {
            site {
              id
              name
              type: __typename
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        reading: {
          site: {
            id: 's1',
            name: 'Site s1',
            type: 'Site',
          },
        },
      },
    });
  });

  it('resolves entity fields when the client owns the __typename response key', async () => {
    const result = await normalizedExecutor({
      schema: supergraph,
      document: parse(/* GraphQL */ `
        query {
          reading {
            site {
              name
              type: __typename
              __typename: id
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        reading: {
          site: {
            name: 'Site s1',
            type: 'Site',
            __typename: 's1',
          },
        },
      },
    });
  });

  it('returns a field of another subgraph under the __typename response key', async () => {
    const result = await normalizedExecutor({
      schema: supergraph,
      document: parse(/* GraphQL */ `
        query {
          reading {
            site {
              __typename: name
              type: __typename
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: { reading: { site: { __typename: 'Site s1', type: 'Site' } } },
    });
  });
});

describe('Aliases that take the name of a field Stitching needs', () => {
  type Part = { num: string; depot: { code: string }; weight?: number };
  const parts: Part[] = [
    { num: 'p1', depot: { code: 'd1' } },
    { num: 'p2', depot: { code: 'd2' } },
  ];
  const items = [
    { __typename: 'Book', id: 'b1' },
    { __typename: 'Toy', id: 't1' },
  ];
  const itemTitle = { title: ({ id }: { id: string }) => `Title ${id}` };

  const subgraphs: Record<string, GraphQLSchema> = {
    store: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@provides", "@shareable"]
            )
          type Query {
            item: Item
            items: [Item!]!
            part: Part
            parts: [Part!]!
            shelf: Shelf
            featured: Part @provides(fields: "name")
          }
          type Mutation {
            touchPart: Part
          }
          interface Item {
            id: ID!
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
          }
          type Shelf {
            part: Part
            parts: [Part!]!
            items: [Item!]!
          }
          type Part @key(fields: "num depot { code }") {
            num: ID!
            depot: Depot!
            label: String
            name: String @external
          }
          type Depot {
            code: ID! @shareable
          }
        `),
        resolvers: {
          Query: {
            item: () => items[0],
            items: () => items,
            part: () => parts[0],
            parts: () => parts,
            shelf: () => ({ part: parts[0], parts, items }),
            featured: () => ({ ...parts[0], name: 'Name p1 d1' }),
          },
          Mutation: { touchPart: () => parts[0] },
          Part: { label: (part: Part) => `Label ${part.num}` },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          interface Item {
            id: ID!
            title: String
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            title: String
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            title: String
          }
          type Part @key(fields: "num depot { code }") {
            num: ID!
            depot: Depot!
            name: String @shareable
            weight: Int
            maker: Maker
            note(lang: String!): String
            recalled: String
          }
          type Maker {
            place: Place
          }
          type Place {
            country: String
          }
          type Depot {
            code: ID! @shareable
            city: String
          }
        `),
        resolvers: {
          Book: itemTitle,
          Toy: itemTitle,
          Part: {
            name: (part: Part) => `Name ${part.num} ${part.depot.code}`,
            weight: (part: Part) => Number(part.num.slice(1)) * 10,
            maker: (part: Part) => ({ place: { country: `Country ${part.num}` } }),
            note: (part: Part, { lang }: { lang: string }) => `Note ${part.num} ${lang}`,
            recalled: (part: Part) => {
              throw new Error(`No recall data for ${part.num}`);
            },
          },
          Depot: { city: (depot: Part['depot']) => `City ${depot.code}` },
        },
      },
    ]),
    shipping: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires", "@shareable"]
            )
          type Part @key(fields: "num depot { code }") {
            num: ID!
            depot: Depot!
            weight: Int @external
            cost: String @requires(fields: "weight")
          }
          type Depot {
            code: ID! @shareable
          }
        `),
        resolvers: {
          Part: { cost: (part: Part) => `Cost ${part.num} ${part.weight}` },
        },
      },
    ]),
  };

  let requests: string[] = [];
  let supergraph: GraphQLSchema;
  beforeAll(async () => {
    supergraph = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl: await composeLocalSchemasWithApollo(
        Object.entries(subgraphs).map(([name, schema]) => ({ name, schema })),
      ),
      onSubschemaConfig(subschemaConfig) {
        const name = subschemaConfig.name.toLowerCase();
        const executor = createDefaultExecutor(subgraphs[name]!);
        subschemaConfig.executor = request => {
          requests.push(`${name}: ${print(request.document)}`);
          return executor(request);
        };
      },
    });
  });
  beforeEach(() => {
    requests = [];
  });

  const run = (query: string, variableValues?: Record<string, unknown>) =>
    normalizedExecutor({
      schema: supergraph,
      document: parse(query),
      variableValues,
    }) as Promise<ExecutionResult>;

  it.each([
    [
      'a single key',
      '{ part { depot: name } item { id: title } }',
      { part: { depot: 'Name p1 d1' }, item: { id: 'Title b1' } },
    ],
    [
      'a key of interface items in a list',
      '{ items { id: title } }',
      { items: [{ id: 'Title b1' }, { id: 'Title t1' }] },
    ],
    [
      'a key inside type conditions',
      '{ items { ... on Book { id: title } ... on Toy { id } } }',
      { items: [{ id: 'Title b1' }, { id: 't1' }] },
    ],
    [
      'a part of a composite key',
      '{ parts { num: name cost } }',
      {
        parts: [
          { num: 'Name p1 d1', cost: 'Cost p1 10' },
          { num: 'Name p2 d2', cost: 'Cost p2 20' },
        ],
      },
    ],
    [
      'every part of a key at once',
      '{ parts { num: cost depot: label } }',
      {
        parts: [
          { num: 'Cost p1 10', depot: 'Label p1' },
          { num: 'Cost p2 20', depot: 'Label p2' },
        ],
      },
    ],
    [
      'a nested key field',
      '{ parts { depot { code: city } } }',
      { parts: [{ depot: { code: 'City d1' } }, { depot: { code: 'City d2' } }] },
    ],
    [
      'a key of a nested entity',
      '{ shelf { part { num: name } parts { num: cost } } }',
      {
        shelf: {
          part: { num: 'Name p1 d1' },
          parts: [{ num: 'Cost p1 10' }, { num: 'Cost p2 20' }],
        },
      },
    ],
    [
      'a @requires input',
      '{ part { weight: name cost } }',
      { part: { weight: 'Name p1 d1', cost: 'Cost p1 10' } },
    ],
    [
      'a @requires input of an entity elsewhere in the query',
      '{ shelf { part { weight: name cost } parts { weight: cost } } }',
      {
        shelf: {
          part: { weight: 'Name p1 d1', cost: 'Cost p1 10' },
          parts: [{ weight: 'Cost p1 10' }, { weight: 'Cost p2 20' }],
        },
      },
    ],
    [
      'a @requires input selected under another name',
      '{ part { weight: cost cost: weight } }',
      { part: { weight: 'Cost p1 10', cost: 10 } },
    ],
    [
      'a @provides field',
      '{ featured { name: cost n: name num: weight } }',
      { featured: { name: 'Cost p1 10', n: 'Name p1 d1', num: 10 } },
    ],
    [
      'a key, with __typename',
      '{ item { id: __typename title } }',
      { item: { id: 'Book', title: 'Title b1' } },
    ],
    [
      '__typename on an interface',
      '{ items { __typename: title kind: __typename } }',
      {
        items: [
          { __typename: 'Title b1', kind: 'Book' },
          { __typename: 'Title t1', kind: 'Toy' },
        ],
      },
    ],
    [
      'a key in a named fragment',
      '{ part { ...P } } fragment P on Part { num: name depot { code: city key: code } }',
      { part: { num: 'Name p1 d1', depot: { code: 'City d1', key: 'd1' } } },
    ],
  ])('returns the client field for %s', async (_, query, data) => {
    expect(await run(query)).toEqual({ data });
  });

  it('fetches fields of the object a composite key reads from', async () => {
    expect(await run('{ part { depot { city } } }')).toEqual({
      data: { part: { depot: { city: 'City d1' } } },
    });
  });

  it('keeps a field when a fragment repeats it with @include', async () => {
    expect(await run('{ part { num ... { num @include(if: false) } label } }')).toEqual({
      data: { part: { num: 'p1', label: 'Label p1' } },
    });
  });

  it.each([true, false])('follows @include and @skip when the variable is %s', async on => {
    const result = await run(
      'query ($on: Boolean!) { part { num: name @include(if: $on) depot: cost @skip(if: $on) name } }',
      { on },
    );
    expect(result).toEqual({
      data: {
        part: { name: 'Name p1 d1', ...(on ? { num: 'Name p1 d1' } : { depot: 'Cost p1 10' }) },
      },
    });
  });

  it('returns the client field for mutations', async () => {
    expect(await run('mutation { touchPart { num: name weight: cost } }')).toEqual({
      data: { touchPart: { num: 'Name p1 d1', weight: 'Cost p1 10' } },
    });
  });

  it('reports errors under the name the client used', async () => {
    const result = await run('{ part { num: recalled depot { key: code } } }');
    expect(result.data).toEqual({ part: { num: null, depot: { key: 'd1' } } });
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]).toMatchObject({
      message: 'No recall data for p1',
      path: ['part', 'num'],
    });
  });

  it('returns the client field when one entity is in the result twice', async () => {
    const execute = getBackboneExecutorBySchema(supergraph);
    const result = await execute({
      document: parse(
        '{ shelf { weight: part { ...P } num: parts { ...P } } } fragment P on Part { num: weight maker { place { num: country } } }',
      ),
      context: {},
    });
    const first = { num: 10, maker: { place: { num: 'Country p1' } } };
    const second = { num: 20, maker: { place: { num: 'Country p2' } } };
    expect(result).toEqual({ data: { shelf: { weight: first, num: [first, second] } } });
  });

  it('returns no internal names when the subgraph request leaves out the outer type', async () => {
    const execute = getBackboneExecutorBySchema(supergraph);
    const result = await execute({
      document: parse(
        '{ shelf { ... on Shelf { items { ... on Toy { __typename id: __typename } } } part @skip(if: true) { num } } }',
      ),
      context: {},
    });
    expect(result).toEqual({
      data: { shelf: { items: [{}, { __typename: 'Toy', id: 'Toy' }] } },
    });
  });

  it('keeps both selections when a root fragment is also spread below a field', async () => {
    const store = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Query {
            child: Query
            details: Detail
          }
          type Detail @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Query: {
            child: () => ({}),
            details: () => ({ id: 'd1' }),
          },
        },
      },
    ]);
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Query {
            _unused: String
          }
          type Detail @key(fields: "id") {
            id: ID!
            left: String
            right: String
          }
        `),
        resolvers: {
          Detail: {
            __resolveReference: () => ({ id: 'd1', left: 'L', right: 'R' }),
          },
        },
      },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl: await composeLocalSchemasWithApollo([
        { name: 'store', schema: store },
        { name: 'catalog', schema: catalog },
      ]),
      onSubschemaConfig(subschemaConfig) {
        subschemaConfig.executor = createDefaultExecutor(
          subschemaConfig.name === 'STORE' ? store : catalog,
        );
      },
    });
    const spreadFirst = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          ...F
          child {
            ...F
            id: details {
              right
            }
          }
        }
        fragment F on Query {
          id: details {
            left
          }
        }
      `),
    });
    expect(spreadFirst).toEqual({
      data: {
        id: { left: 'L' },
        child: { id: { left: 'L', right: 'R' } },
      },
    });
    const fieldFirst = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          child {
            id: details {
              right
            }
            ...F
          }
          ...F
        }
        fragment F on Query {
          id: details {
            left
          }
        }
      `),
    });
    expect(fieldFirst).toEqual({
      data: {
        id: { left: 'L' },
        child: { id: { right: 'R', left: 'L' } },
      },
    });
  });

  it.each([
    [
      'an alias and a plain field',
      '{ part { label: name } parts { label } }',
      { part: { label: 'Name p1 d1' }, parts: [{ label: 'Label p1' }, { label: 'Label p2' }] },
    ],
    [
      'two aliases',
      '{ parts { x: cost } part { x: name } }',
      { parts: [{ x: 'Cost p1 10' }, { x: 'Cost p2 20' }], part: { x: 'Name p1 d1' } },
    ],
    [
      'three aliases',
      '{ part { x: label } parts { x: name } shelf { part { x: cost } } }',
      {
        part: { x: 'Label p1' },
        parts: [{ x: 'Name p1 d1' }, { x: 'Name p2 d2' }],
        shelf: { part: { x: 'Cost p1 10' } },
      },
    ],
    [
      'other arguments',
      '{ part { note(lang: "en") } parts { note(lang: "de") } }',
      { part: { note: 'Note p1 en' }, parts: [{ note: 'Note p1 de' }, { note: 'Note p2 de' }] },
    ],
    [
      'fields of an object without a key',
      '{ part { cost depot { x: city } } parts { cost depot { x: code } } }',
      {
        part: { cost: 'Cost p1 10', depot: { x: 'City d1' } },
        parts: [
          { cost: 'Cost p1 10', depot: { x: 'd1' } },
          { cost: 'Cost p2 20', depot: { x: 'd2' } },
        ],
      },
    ],
    [
      'an interface and one of its types',
      '{ item { ... on Book { x: title } } items { x: id } }',
      { item: { x: 'Title b1' }, items: [{ x: 'b1' }, { x: 't1' }] },
    ],
    [
      'named fragments',
      '{ shelf { part { ...A } parts { ...B } } } fragment A on Part { x: name } fragment B on Part { x: label }',
      { shelf: { part: { x: 'Name p1 d1' }, parts: [{ x: 'Label p1' }, { x: 'Label p2' }] } },
    ],
  ])('keeps one response name apart in two places for %s', async (_, query, data) => {
    expect(await run(query)).toEqual({ data });
    const execute = getBackboneExecutorBySchema(supergraph);
    expect(await execute({ document: parse(query), context: {} })).toEqual({ data });
  });

  it('sends as many requests as for any other alias', async () => {
    await run('{ parts { num: name weight: cost } }');
    const clashing = requests.length;
    requests = [];
    await run('{ parts { first: name second: cost } }');
    expect(clashing).toBe(requests.length);
  });

  it('sends as many requests as for two aliases when one name is in two places', async () => {
    await run('{ part { x: name } parts { x: label } }');
    const shared = requests.length;
    requests = [];
    await run('{ part { x: name } parts { y: label } }');
    expect(shared).toBe(requests.length);
  });

  it('keeps a shared response name in the requests when no object can have both fields', async () => {
    expect(await run('{ part { x: label } item { x: title } }')).toEqual({
      data: { part: { x: 'Label p1' }, item: { x: 'Title b1' } },
    });
    expect(requests.join()).not.toContain('__stitch_alias_');
  });

  it.each([
    ['__type', '{ part { x: name } __type(name: "Part") { x: name } }'],
    ['__schema', '{ part { x: name } __schema { x: queryType { name } } }'],
    [
      'a fragment on __Type',
      '{ part { x: name } __type(name: "Part") { ...F } } fragment F on __Type { x: name }',
    ],
  ])('keeps the client names of introspection fields for %s', async (_, query) => {
    const result = await run(query);
    expect(result.errors).toBeUndefined();
    expect(JSON.stringify(result.data)).not.toContain('__stitch_alias_');
    if (query.includes('__schema')) {
      expect(result.data).toMatchObject({ __schema: { x: { name: 'Query' } } });
    } else {
      expect(result.data).toMatchObject({ __type: { x: 'Part' } });
    }
  });

  it('keeps both values when one response name is also an introspection alias', async () => {
    expect(
      await run(
        '{ parts { label: name } part { label: cost } __type(name: "Part") { label: name } }',
      ),
    ).toEqual({
      data: {
        parts: [{ label: 'Name p1 d1' }, { label: 'Name p2 d2' }],
        part: { label: 'Cost p1 10' },
        __type: { label: 'Part' },
      },
    });
  });

  it.each([
    [
      'a direct __type field',
      '{ part { label: cost } parts { label: name } __type(name: "Part") { label: name } }',
      'label',
    ],
    [
      'a fragment on __Type',
      '{ part { x: cost } parts { x: name } __type(name: "Part") { ...F } } fragment F on __Type { x: name }',
      'x',
    ],
  ])('keeps a renamed introspection alias for %s', async (_, query, alias) => {
    expect(await run(query)).toEqual({
      data: {
        part: { [alias]: 'Cost p1 10' },
        parts: [{ [alias]: 'Name p1 d1' }, { [alias]: 'Name p2 d2' }],
        __type: { [alias]: 'Part' },
      },
    });
  });
});
