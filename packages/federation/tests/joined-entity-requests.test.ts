import {
  buildSchema,
  GraphQLError,
  parse,
  print,
  printSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { buildQueryPlan } from '@graphql-tools/stitch';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { composeLocalSchemasWithApollo } from './helpers/composeLocalSchemasWithApollo';

/** Every object has all of its fields, so one schema can answer a query without any subgraph. */
const types = ['Book', 'Toy', 'Mag'];
const item = (n: number) => ({
  __typename: types[n % 3],
  id: `${types[n % 3]}:${n}`,
  title: `title ${n}`,
  pages: n,
  age: n,
  stock: n * 10,
  reviews: () => [review(n), review(n + 1), review(n + 2)],
});
const user = (n: number): Record<string, unknown> => ({
  __typename: 'User',
  id: `User:${n}`,
  nick: `nick ${n}`,
  name: `name ${n}`,
  home: { __typename: 'Address', city: `city ${n}` },
  score: n,
  friend: () => user(n + 1),
  reviews: () => [review(n + 2)],
});
const review = (n: number): Record<string, unknown> => ({
  __typename: 'Review',
  id: `Review:${n}`,
  text: `text ${n}`,
  author: () => user(n),
  plain: () => user(n + 1),
  fav: () => user(n + 2),
  item: () => item(n + 1),
  any: () => item(n % 3 === 0 ? n + 3 : n + 3 - (n % 3 === 2 ? 1 : 0)),
});
const root = {
  items: () => [0, 1, 2, 3, 4].map(item),
  any: () => [0, 1, 3].map(item),
  toy: () => item(1),
  reviews: () => [1, 2, 3].map(review),
  me: () => user(1),
};

const number = ({ id }: { id: string }) => Number(id.split(':')[1]);
const references = {
  Book: { __resolveReference: (key: { id: string }) => item(number(key)) },
  Toy: { __resolveReference: (key: { id: string }) => item(number(key)) },
  Mag: { __resolveReference: (key: { id: string }) => item(number(key)) },
  User: { __resolveReference: (key: { id: string }) => user(number(key)) },
  Review: { __resolveReference: (key: { id: string }) => review(number(key)) },
};

function subgraph(typeDefs: string, resolvers: Record<string, Record<string, unknown>>) {
  return buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.3"
            import: ["@key", "@shareable", "@external", "@provides"]
          )
        ${typeDefs}
      `),
      resolvers,
    },
  ]);
}

/** `social` can only return an external field below a field that provides it. */
const provided = (field: string) => (parent: Record<string, any>) => ({
  ...parent[field](),
  provided: true,
});
const external = (field: string) => (parent: Record<string, unknown>) => {
  if (!parent.provided) {
    throw new Error(`${field} is not provided here`);
  }
  return parent[field];
};

const subgraphs = {
  catalog: subgraph(
    /* GraphQL */ `
      type Query {
        items: [Item]
        any: [Any]
        toy: Toy
      }
      interface Item {
        id: ID!
        title: String
      }
      union Any = Book | Toy
      type Book implements Item @key(fields: "id") {
        id: ID!
        title: String @shareable
        pages: Int
      }
      type Toy implements Item @key(fields: "id") {
        id: ID!
        title: String @shareable
        age: Int
      }
      type Mag implements Item @key(fields: "id") {
        id: ID!
        title: String @shareable
      }
    `,
    {
      Query: { items: root.items, any: root.any, toy: root.toy },
      Book: references.Book,
      Toy: references.Toy,
      Mag: references.Mag,
    },
  ),
  social: subgraph(
    /* GraphQL */ `
      type Query {
        reviews: [Review]
      }
      interface Item {
        id: ID!
        reviews: [Review]
      }
      union Any = Book | Toy
      type Book implements Item @key(fields: "id") {
        id: ID!
        reviews: [Review]
        title: String @external
      }
      type Toy implements Item @key(fields: "id") {
        id: ID!
        reviews: [Review]
        title: String @external
      }
      type Mag implements Item @key(fields: "id") {
        id: ID!
        reviews: [Review]
      }
      type Review @key(fields: "id") {
        id: ID!
        text: String
        author: User @provides(fields: "nick")
        plain: User
        fav: User @provides(fields: "home { city }")
        item: Item @provides(fields: "... on Book { title } ... on Toy { title }")
        any: Any
      }
      type User @key(fields: "id") {
        id: ID!
        nick: String @external
        home: Address @external
        reviews: [Review]
      }
      type Address @shareable {
        city: String
      }
    `,
    {
      Query: { reviews: root.reviews },
      Book: { ...references.Book, title: external('title') },
      Toy: { ...references.Toy, title: external('title') },
      Mag: references.Mag,
      User: { ...references.User, nick: external('nick'), home: external('home') },
      Review: {
        ...references.Review,
        author: provided('author'),
        fav: provided('fav'),
        item: provided('item'),
      },
    },
  ),
  accounts: subgraph(
    /* GraphQL */ `
      type Query {
        me: User
      }
      type User @key(fields: "id") {
        id: ID!
        nick: String @shareable
        name: String
        home: Address @shareable
        friend: User
      }
      type Address @shareable {
        city: String
      }
    `,
    { Query: { me: root.me }, User: references.User },
  ),
  stock: subgraph(
    /* GraphQL */ `
      type Query {
        unused: Int
      }
      type Book @key(fields: "id") {
        id: ID!
        stock: Int
      }
      type Toy @key(fields: "id") {
        id: ID!
        stock: Int
      }
      type User @key(fields: "id") {
        id: ID!
        score: Int
      }
    `,
    { Book: references.Book, Toy: references.Toy, User: references.User },
  ),
};

let supergraphSdl: string;
beforeAll(async () => {
  supergraphSdl = await composeLocalSchemasWithApollo(
    Object.entries(subgraphs).map(([name, schema]) => ({ name, schema })),
  );
});

async function run(query: string, variableValues?: Record<string, boolean>) {
  const requests: string[] = [];
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubschemaConfig(subschemaConfig) {
      const name = subschemaConfig.name.toLowerCase() as keyof typeof subgraphs;
      const executor = createDefaultExecutor(subgraphs[name]);
      subschemaConfig.executor = async request => {
        requests.push(name);
        // Without a delay, a request that starts too early can still see the result it needs.
        await Promise.resolve();
        return executor(request);
      };
    },
  });
  const document = parse(query);
  const result = await normalizedExecutor({ schema, document, variableValues });
  const expected = await normalizedExecutor({
    schema: buildSchema(printSchema(schema)),
    document,
    variableValues,
    rootValue: root,
  });
  expect(result).toEqual(expected);
  return requests.sort();
}

describe('requests for entities of the same subgraph', () => {
  it.each([
    {
      name: 'joins one that is ready early with a later one',
      query: '{ items { ... on Toy { stock reviews { author { score } } } } }',
      requests: ['catalog', 'social', 'stock'],
    },
    {
      name: 'joins two that wait for different parts of the same request',
      query: '{ items { ... on Mag { reviews { author { name } } } reviews { fav { nick } } } }',
      requests: ['accounts', 'catalog', 'social'],
    },
    {
      name: 'joins two for one type when one of them selects nested objects',
      query: '{ reviews { plain { home { city } } author { reviews { fav { nick } } name } } }',
      requests: ['accounts', 'accounts', 'social'],
    },
    {
      name: 'leaves one out when its parent request returns the same fields',
      query: '{ items { reviews { author { reviews { item { id title } } } } } }',
      requests: ['catalog', 'catalog', 'social'],
    },
    {
      name: 'finds provided fields when a field is selected twice',
      query: '{ me { reviews { author { nick } author { n2: nick } } } }',
      requests: ['accounts', 'social'],
    },
  ])('$name', async ({ query, requests }) => {
    expect(await run(query)).toEqual(requests);
  });

  it.each([
    { on: true, requests: ['catalog', 'stock'] },
    { on: false, requests: ['catalog', 'stock'] },
  ])('sends one when only a part has a condition: $on', async ({ on, requests }) => {
    const query = /* GraphQL */ `
      query ($on: Boolean!) {
        any {
          ... on Toy {
            stock @include(if: $on)
          }
          ... on Toy {
            stock
          }
          ... on Book {
            stock
          }
        }
      }
    `;
    expect(await run(query, { on })).toEqual(requests);
  });

  it.each(['field', 'entity', 'request'])(
    'reports a failed %s of a partly conditional request at the fields it fills',
    async failure => {
      const schema = getStitchedSchemaFromSupergraphSdl({
        supergraphSdl,
        onSubschemaConfig(subschemaConfig) {
          const name = subschemaConfig.name.toLowerCase() as keyof typeof subgraphs;
          const executor = createDefaultExecutor(subgraphs[name]);
          subschemaConfig.executor = async request => {
            if (name !== 'stock') {
              return executor(request);
            }
            if (failure === 'request') {
              throw new Error('stock is down');
            }
            const { data } = (await executor(request)) as { data: { _entities: any[] } };
            const suffix = failure === 'field' ? ['stock'] : [];
            return {
              data: {
                _entities: data._entities.map(entity =>
                  failure === 'field' ? { ...entity, stock: null } : null,
                ),
              } as any,
              errors: data._entities.map(
                (_, i) => new GraphQLError('no stock', { path: ['_entities', i, ...suffix] }),
              ),
            };
          };
        },
      });
      const document = parse(/* GraphQL */ `
        query ($on: Boolean!) {
          any {
            ... on Toy {
              stock @include(if: $on)
            }
            ... on Book {
              stock
            }
          }
        }
      `);
      for (const [on, indices] of [
        [true, [0, 1, 2]],
        [false, [0, 2]],
      ] as const) {
        const result = (await normalizedExecutor({
          schema,
          document,
          variableValues: { on },
        })) as { errors?: GraphQLError[] };
        expect(result.errors?.map(error => error.path)).toEqual(
          indices.map(i => ['any', i, 'stock']),
        );
      }
    },
  );

  it.each([
    '{ toy { reviews { author { friend { score } reviews { plain { score } } } } } }',
    '{ toy { reviews { author { friend { nick ... { score } } } } } }',
    '{ items { ... on Mag { reviews { fav { friend { score } } } reviews { fav { score } } } } }',
    '{ any { ... on Toy { reviews { author { name } } } ... on Toy { reviews { author { friend { reviews { text } } } } } } }',
    '{ any { ... on Book { reviews { item { ... on Book { pages } } } } ... on Book { reviews { plain { nick reviews { item { ... on Book { pages } title } } } } } } }',
    '{ toy { reviews { any { ... on Toy { reviews { item { title } } } ... on Toy { reviews { item { id } } } } } } }',
    '{ items { ... on Toy { reviews { item { ... on Toy { reviews { item { title } } } } item { ... on Toy { reviews { item { id } } title } } } } } }',
  ])('returns every field: %s', async query => {
    await run(query);
  });

  it.each([true, false])(
    'returns every field below a repeated field with a condition: %s',
    async b => {
      await run(
        /* GraphQL */ `
          query ($b: Boolean!) {
            any {
              ... on Toy {
                reviews {
                  plain {
                    score
                  }
                }
                reviews {
                  plain @skip(if: $b) {
                    reviews {
                      any {
                        ... on Toy {
                          title
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        `,
        { b },
      );
    },
  );

  it.each([
    { a: true, b: true, requests: ['accounts', 'accounts', 'social', 'stock'] },
    { a: true, b: false, requests: ['accounts', 'social'] },
    { a: false, b: true, requests: ['accounts', 'social', 'stock'] },
    { a: false, b: false, requests: ['social'] },
  ])(
    'asks for no field twice when requests have conditions: $a, $b',
    async ({ requests, ...variables }) => {
      const actual = await run(
        /* GraphQL */ `
          query ($a: Boolean!, $b: Boolean!) {
            reviews {
              author @include(if: $b) {
                name
                reviews {
                  item {
                    ... on Toy {
                      stock
                    }
                  }
                }
              }
              fav {
                home {
                  city
                }
                name @include(if: $a)
              }
            }
          }
        `,
        variables,
      );
      expect(actual).toEqual(requests);
    },
  );

  it('leaves out a nested one below a field with a condition', async () => {
    const query = /* GraphQL */ `
      query ($on: Boolean!) {
        any {
          ... on Toy {
            id
            reviews @include(if: $on) {
              plain {
                nick
              }
              author {
                score
                friend {
                  id
                  nick
                  friend {
                    name @skip(if: $on)
                  }
                }
              }
            }
            ... {
              __typename
              age
            }
          }
        }
      }
    `;
    expect(await run(query, { on: true })).toEqual(['accounts', 'catalog', 'social', 'stock']);
  });

  it('leaves out one that a joined request covers', async () => {
    const query = /* GraphQL */ `
      query ($on: Boolean!) {
        any {
          ... on Toy {
            reviews {
              author @include(if: $on) {
                reviews {
                  author {
                    name
                  }
                }
                friend {
                  home {
                    city
                  }
                }
              }
            }
            reviews {
              author {
                home {
                  city
                }
                name
              }
            }
          }
          ... on Book {
            reviews {
              author {
                nick
              }
            }
          }
        }
      }
    `;
    expect(await run(query, { on: false })).toEqual(['accounts', 'catalog', 'social']);
    await run(query, { on: true });
  });

  it('lists the same fields of a type once in a joined request', () => {
    const document = parse(/* GraphQL */ `
      {
        reviews {
          any {
            ... on Toy {
              title
              reviews {
                any {
                  ... on Book {
                    pages
                  }
                  ... on Toy {
                    title
                    age
                  }
                }
              }
            }
          }
          plain {
            reviews {
              any {
                ... on Toy {
                  age
                }
              }
            }
          }
        }
      }
    `);
    const schema = getStitchedSchemaFromSupergraphSdl({ supergraphSdl });
    const { plan, incomplete } = buildQueryPlan(
      schema,
      document.definitions[0] as OperationDefinitionNode,
      {},
    );
    expect(incomplete).toBeFalsy();
    const batches = plan.nodes.filter(node => node.kind === 'BatchFetch');
    expect(batches.length).toBeGreaterThan(0);
    for (const batch of batches) {
      const fields = batch.aliases.map(
        part => `${part.entityTypeName} ${print(part.selectionSet)}`,
      );
      expect(fields).toEqual([...new Set(fields)]);
    }
  });
});
