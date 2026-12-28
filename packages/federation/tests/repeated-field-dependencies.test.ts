import { parse, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { composeLocalSchemasWithApollo } from './helpers/composeLocalSchemasWithApollo';

const book = { __typename: 'Book', id: 'b1' };
const reviews = () => [{ id: 'r1', author: { id: 'u2' } }];

const schemas = {
  accounts: buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          me: User
        }
        type User @key(fields: "id") {
          id: ID!
          name: String
        }
      `),
      resolvers: {
        Query: { me: () => ({ id: 'u1' }) },
        User: { name: ({ id }: { id: string }) => `name of ${id}` },
      },
    },
  ]),
  social: buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          item: Item
        }
        type Review {
          id: ID!
          author: User
        }
        union Hit = Book | Toy
        interface Item {
          id: ID!
          reviews: [Review]
        }
        type Book implements Item @key(fields: "id") {
          id: ID!
          reviews: [Review]
        }
        type Toy implements Item @key(fields: "id") {
          id: ID!
          reviews: [Review]
        }
        type User @key(fields: "id") {
          id: ID!
          item: Item
          hit: Hit
        }
      `),
      resolvers: {
        Query: { item: () => book },
        Book: { reviews },
        Toy: { reviews },
        User: { item: () => book, hit: () => book },
      },
    },
  ]),
};

async function run(
  query: string,
  variableValues?: Record<string, unknown>,
  subgraphs: Record<string, GraphQLSchema> = schemas,
) {
  const fetches: string[] = [];
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: await composeLocalSchemasWithApollo(
      Object.entries(subgraphs).map(([name, schema]) => ({ name, schema })),
    ),
    onSubschemaConfig(subschemaConfig) {
      const name = subschemaConfig.name.toLowerCase();
      const executor = createDefaultExecutor(subgraphs[name]!);
      subschemaConfig.executor = async request => {
        fetches.push(name);
        // Without a delay, a fetch that starts too early can still see the result it needs.
        await Promise.resolve();
        return executor(request);
      };
    },
  });
  const result = await normalizedExecutor({ schema, document: parse(query), variableValues });
  return { result, fetches };
}

describe('a field selected again with other nested fields', () => {
  const name = { author: { name: 'name of u2' } };
  const both = { id: 'r1', ...name };
  const nested = ['accounts', 'social', 'accounts'];

  it.each([
    {
      name: 'on an interface and then on an object type',
      query: '{ me { item { reviews { id } ... on Book { reviews { author { name } } } } } }',
      data: { me: { item: { reviews: [both] } } },
      fetches: nested,
    },
    {
      name: 'on an object type and then on the interface',
      query: '{ me { item { ... on Book { reviews { author { name } } } reviews { id } } } }',
      data: { me: { item: { reviews: [both] } } },
      fetches: nested,
    },
    {
      name: 'under a named fragment',
      query:
        '{ me { item { reviews { id } ...F } } } fragment F on Book { reviews { author { name } } }',
      data: { me: { item: { reviews: [both] } } },
      fetches: nested,
    },
    {
      name: 'under the same alias',
      query: '{ me { item { r: reviews { id } ... on Book { r: reviews { author { name } } } } } }',
      data: { me: { item: { r: [both] } } },
      fetches: nested,
    },
    {
      name: 'twice in one fragment on a union',
      query: '{ me { hit { ... on Book { reviews { id } reviews { author { name } } } } } }',
      data: { me: { hit: { reviews: [both] } } },
      fetches: nested,
    },
    {
      name: 'twice on an interface',
      query: '{ me { item { reviews { id } reviews { author { name } } } } }',
      data: { me: { item: { reviews: [both] } } },
      fetches: nested,
    },
    {
      name: 'three times on an interface below a root field',
      query: '{ item { reviews { id } reviews { author { id } } reviews { author { name } } } }',
      data: { item: { reviews: [{ id: 'r1', author: { id: 'u2', name: 'name of u2' } }] } },
      fetches: ['social', 'accounts'],
    },
    {
      name: 'below a root field',
      query: '{ item { reviews { id } ... on Book { reviews { author { name } } } } }',
      data: { item: { reviews: [both] } },
      fetches: ['social', 'accounts'],
    },
  ])('waits for the fetch that returns it: $name', async ({ query, data, fetches }) => {
    const actual = await run(query);
    expect(actual).toEqual({ result: { data }, fetches });
  });

  it('waits for the fetch that returns it: behind a condition', async () => {
    const query = /* GraphQL */ `
      query ($on: Boolean!) {
        me {
          item {
            reviews {
              id
            }
            ... on Book {
              reviews @include(if: $on) {
                author {
                  name
                }
              }
            }
          }
        }
      }
    `;
    const included = await run(query, { on: true });
    expect(included.result).toEqual({ data: { me: { item: { reviews: [both] } } } });
    const excluded = await run(query, { on: false });
    expect(excluded.result).toEqual({ data: { me: { item: { reviews: [{ id: 'r1' }] } } } });
  });

  it.each([
    'reviews @include(if: $id) { id } reviews @include(if: $name) { author { name } }',
    'reviews @include(if: $name) { author { name } } reviews @include(if: $id) { id }',
  ])('returns the same data for every value of the conditions: %s', async selections => {
    const query = `query ($id: Boolean!, $name: Boolean!) { me { item { __typename ${selections} } } }`;
    for (const variables of [
      { id: true, name: true },
      { id: true, name: false },
      { id: false, name: true },
      { id: false, name: false },
    ]) {
      const review = { ...(variables.id && { id: 'r1' }), ...(variables.name && name) };
      const { result } = await run(query, variables);
      expect(result).toEqual({
        data: {
          me: {
            item: {
              __typename: 'Book',
              ...((variables.id || variables.name) && { reviews: [review] }),
            },
          },
        },
      });
    }
  });

  it('waits for a field that `@requires` needs', async () => {
    const subgraph = (typeDefs: string, resolvers: Record<string, any>) =>
      buildSubgraphSchema([
        {
          typeDefs: parse(/* GraphQL */ `
            extend schema
              @link(
                url: "https://specs.apollo.dev/federation/v2.3"
                import: ["@key", "@external", "@requires"]
              )
            ${typeDefs}
          `),
          resolvers,
        },
      ]);
    const subgraphs = {
      social: subgraph(
        /* GraphQL */ `
          type Query {
            me: User
          }
          type User {
            favorite: Item
          }
          interface Item {
            id: ID!
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
          }
          type Review @key(fields: "id") {
            id: ID!
            item: Item
            book: Book
          }
        `,
        {
          Query: { me: () => ({ favorite: book }) },
          Book: { reviews: () => [{ id: 'r1', item: book, book: { id: 'b2' } }] },
        },
      ),
      catalog: subgraph(
        /* GraphQL */ `
          type Query {
            books: [Book]
          }
          interface Item {
            id: ID!
            title: String
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            title: String
            isbn: String
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            title: String
          }
        `,
        {
          Book: {
            title: ({ id }: { id: string }) => `title of ${id}`,
            isbn: ({ id }: { id: string }) => `isbn of ${id}`,
          },
        },
      ),
      stock: subgraph(
        /* GraphQL */ `
          type Book @key(fields: "id") {
            id: ID!
            isbn: String @external
            shelf: String @requires(fields: "isbn")
          }
        `,
        { Book: { shelf: ({ isbn }: { isbn?: string }) => `shelf of ${isbn}` } },
      ),
    };
    const query = /* GraphQL */ `
      {
        me {
          favorite {
            ... on Book {
              title
              reviews {
                item {
                  title
                }
              }
            }
            ... on Book {
              shelf
              ... {
                reviews {
                  book {
                    shelf
                  }
                }
              }
            }
          }
        }
      }
    `;
    const { result } = await run(query, undefined, subgraphs);
    expect(result).toEqual({
      data: {
        me: {
          favorite: {
            title: 'title of b1',
            shelf: 'shelf of isbn of b1',
            reviews: [{ item: { title: 'title of b1' }, book: { shelf: 'shelf of isbn of b2' } }],
          },
        },
      },
    });
  });
});
