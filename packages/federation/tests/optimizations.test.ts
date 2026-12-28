import { getOperationAST, GraphQLSchema, parse, print } from 'graphql';
import { kebabCase } from 'lodash';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { buildQueryPlan, getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import type { ExecutionRequest, Executor } from '@graphql-tools/utils';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { getServiceInputs, getSupergraph } from './fixtures/gateway/supergraph';
import {
  Aschema,
  Bschema,
  Cschema,
  Dschema,
  Eschema,
} from './fixtures/optimizations/awareness-of-other-fields';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';
import { composeLocalSchemasWithApollo } from './helpers';

describe('Optimizations', () => {
  let serviceCallCnt: Record<string, number>;
  let schema: GraphQLSchema;
  beforeEach(async () => {
    serviceCallCnt = {};
    const serviceInputs = getServiceInputs();
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl: await getSupergraph(),
      onSubschemaConfig(subschemaConfig) {
        const subgraphName = subschemaConfig.name.toLowerCase();
        const serviceInput = serviceInputs.find(input => input.name === subgraphName);
        if (!serviceInput) {
          throw new Error(`Service ${subgraphName} not found`);
        }
        const executor = createDefaultExecutor(serviceInput.schema);
        serviceCallCnt[subgraphName] = 0;
        subschemaConfig.executor = args => {
          serviceCallCnt[subgraphName]!++;
          return executor(args);
        };
      },
    });
  });
  it('should not do extra calls with "@provides"', async () => {
    const query = /* GraphQL */ `
      query {
        topProducts {
          name
          reviews {
            body
            author {
              username
            }
          }
        }
      }
    `;
    const providesResult = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    expect((providesResult as any).errors).toBeUndefined();
    expect(providesResult).toEqual({
      data: {
        topProducts: [
          {
            name: 'Table',
            reviews: [
              {
                body: 'Love it!',
                author: { username: '@ada' },
              },
              {
                body: 'Prefer something else.',
                author: { username: '@complete' },
              },
            ],
          },
          {
            name: 'Couch',
            reviews: [
              {
                body: 'Too expensive.',
                author: { username: '@ada' },
              },
            ],
          },
          {
            name: 'Chair',
            reviews: [
              {
                body: 'Could be better.',
                author: { username: '@complete' },
              },
            ],
          },
        ],
      },
    });
    expect(serviceCallCnt['accounts']).toBe(0);
  });
  it('should do deduplication', async () => {
    const query = /* GraphQL */ `
      fragment User on User {
        id
        username
        name
      }

      fragment Review on Review {
        id
        body
      }

      fragment Product on Product {
        inStock
        name
        price
        shippingEstimate
        upc
        weight
      }

      query TestQuery {
        users {
          ...User
          reviews {
            ...Review
            product {
              ...Product
              reviews {
                ...Review
                author {
                  ...User
                  reviews {
                    ...Review
                    product {
                      ...Product
                    }
                  }
                }
              }
            }
          }
        }
        topProducts {
          ...Product
          reviews {
            ...Review
            author {
              ...User
              reviews {
                ...Review
                product {
                  ...Product
                }
              }
            }
          }
        }
      }
    `;
    const dedupeResult = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    expect(dedupeResult).toMatchObject({
      data: {
        users: expect.any(Array),
        topProducts: expect.any(Array),
      },
    });
    expect((dedupeResult as { errors?: unknown }).errors).toBeUndefined();
    expect(serviceCallCnt).toMatchObject({
      // Root `users` / `topProducts` seed entity-reuse; nested author/product
      // stubs reuse the same IDs (fixture is a closed set) so accounts/products
      // each get one HTTP — not a second `_entities` round trip.
      accounts: 1,
      // Computed fields coalesce inventory @requires into one node.
      inventory: 1,
      products: 1,
      // BatchFetch coalesces User.reviews + Product.reviews into one node.
      reviews: 1,
    });
  });

  it('root Query fetches seed entity reuse across overlapping nested IDs', async () => {
    // Narrower query: root users + nested author under products must not
    // re-hit accounts when author IDs ⊆ users().
    const query = /* GraphQL */ `
      query {
        users {
          id
          username
          name
        }
        topProducts {
          upc
          name
          price
          weight
          reviews {
            id
            body
            author {
              id
              username
              name
            }
          }
        }
      }
    `;
    const result = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    expect((result as { errors?: unknown }).errors).toBeUndefined();
    expect(result).toMatchObject({
      data: {
        users: expect.any(Array),
        topProducts: expect.any(Array),
      },
    });
    // Nested authors are ids 1/2 — same as root users. Without root→entity
    // reuse seeding, accounts would be 2 (root + `_entities`).
    expect(serviceCallCnt['accounts']).toBe(1);
    expect(serviceCallCnt['products']).toBe(1);
    expect(serviceCallCnt['reviews']).toBe(1);
  });
});

describe('awareness-of-other-fields', () => {
  let supergraphSdl: string;
  let gwSchema: GraphQLSchema;
  let subgraphCalls: { [subgraph: string]: number } = {};
  function getTracedExecutor(subgraphName: string, schema: GraphQLSchema): Executor {
    const executor = createDefaultExecutor(schema);
    return function tracedExecutor(execReq: ExecutionRequest) {
      subgraphCalls[subgraphName] = (subgraphCalls[subgraphName] || 0) + 1;
      return executor(execReq);
    };
  }
  afterEach(() => {
    subgraphCalls = {};
  });
  beforeAll(async () => {
    supergraphSdl = await composeLocalSchemasWithApollo([
      {
        name: 'A',
        schema: Aschema,
      },
      {
        name: 'B',
        schema: Bschema,
      },
      {
        name: 'C',
        schema: Cschema,
      },
      {
        name: 'D',
        schema: Dschema,
      },
      {
        name: 'E',
        schema: Eschema,
      },
    ]);
    gwSchema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const subgraphName = subschemaConfig.name;
        switch (subgraphName) {
          case 'A':
            subschemaConfig.executor = getTracedExecutor(subgraphName, Aschema);
            break;
          case 'B':
            subschemaConfig.executor = getTracedExecutor(subgraphName, Bschema);
            break;
          case 'C':
            subschemaConfig.executor = getTracedExecutor(subgraphName, Cschema);
            break;
          case 'D':
            subschemaConfig.executor = getTracedExecutor(subgraphName, Dschema);
            break;
          case 'E':
            subschemaConfig.executor = getTracedExecutor(subgraphName, Eschema);
            break;
          default:
            throw new Error(`Unknown subgraph ${subgraphName}`);
        }
      },
    });
  });
  it('do not call A subgraph as an extra', async () => {
    const result = await normalizedExecutor({
      schema: gwSchema,
      document: parse(/* GraphQL */ `
        query {
          user(id: 1) {
            nickname
            money
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        user: {
          nickname: 'Ali',
          money: '1000 USD',
        },
      },
    });
    expect(subgraphCalls).toEqual({
      B: 1,
      C: 1,
      D: 1,
      E: 1,
    });
  });
});

it('prevents recursively depending fields in case of multiple keys', async () => {
  const authors = [
    {
      __typename: 'Author',
      id: '1',
      name: 'John Doe',
    },
    {
      __typename: 'Author',
      id: '2',
      name: 'Jane Doe',
    },
    {
      __typename: 'Author',
      id: '3',
      name: 'Max Mustermann',
    },
  ];
  const books = [
    {
      __typename: 'Book',
      id: '1',
      upc: '1_upc',
      author: authors[0],
    },
    {
      __typename: 'Book',
      id: '2',
      upc: '2_upc',
      authorId: '2',
      author: authors[1],
    },
    {
      __typename: 'Book',
      id: '3',
      upc: '3_upc',
      author: authors[2],
    },
  ];
  const booksSchema = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Book @key(fields: "id") @key(fields: "upc") {
          id: ID!
          upc: ID!
        }
      `),
      resolvers: {
        Book: {
          __resolveReference(reference: { id?: string; upc?: string }) {
            if (reference.id) {
              return books.find(book => book.id === reference.id);
            }
            if (reference.upc && reference.upc !== '3_upc') {
              return books.find(book => book.upc === reference.upc);
            }
            return null;
          },
        },
      },
    },
  ]);
  const multiLocationMgmt = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type BookContainer { # the type that is used in a collection
          id: ID!
          # ... other stuff here
          source: Book!
        }

        type Book @key(fields: "upc") {
          upc: ID!
        }

        type Query {
          viewer: Viewer
        }

        type Viewer {
          booksContainer: BooksContainerResult
        }

        type BooksContainerResult {
          edges: [BooksContainerEdge!]!
          pageInfo: PageInfo!
        }

        type BooksContainerEdge {
          node: BookContainer!
          cursor: String!
        }

        type PageInfo {
          endCursor: String
        }
      `),
      resolvers: {
        Query: {
          viewer() {
            return {
              booksContainer: {
                edges: [
                  {
                    node: {
                      id: '1',
                      source: {
                        upc: '1_upc',
                      },
                    },
                    cursor: '1',
                  },
                  {
                    node: {
                      id: '2',
                      source: {
                        upc: '2_upc',
                      },
                    },
                    cursor: '2',
                  },
                  {
                    node: {
                      id: '3',
                      source: {
                        upc: '3_upc',
                      },
                    },
                    cursor: '3',
                  },
                ],
                pageInfo: {
                  endCursor: '3',
                },
              },
            };
          },
        },
      },
    },
  ]);
  const authorsSchema = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Author @key(fields: "id") {
          id: ID!
          name: String!
        }
        type Book @key(fields: "id") {
          id: ID!
          author: Author
        }
      `),
      resolvers: {
        Book: {
          __resolveReference(reference: { id?: string }) {
            if (!reference) {
              throw new Error('No reference');
            }
            if (!reference.id) {
              throw new Error('No id');
            }
            return books.find(book => book.id === reference.id);
          },
        },
      },
    },
  ]);

  const supergraphSdl = await composeLocalSchemasWithApollo([
    {
      name: 'books',
      schema: booksSchema,
    },
    {
      name: 'authors',
      schema: authorsSchema,
    },
    {
      name: 'other-service',
      schema: multiLocationMgmt,
    },
  ]);
  let subgraphCallsMap: Record<
    string,
    {
      query: string;
      variables: any;
    }[]
  > = {};
  function createTracedExecutor(subgraphName: string, schema: GraphQLSchema): Executor {
    const executor = createDefaultExecutor(schema);
    return function tracedExecutor(execReq) {
      subgraphCallsMap[subgraphName] ||= [];
      subgraphCallsMap[subgraphName].push({
        query: print(execReq.document),
        variables: execReq.variables,
      });
      return executor(execReq);
    };
  }
  const gwSchema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubschemaConfig(subschemaConfig) {
      const subgraphName = kebabCase(subschemaConfig.name);
      switch (subgraphName) {
        case 'books':
          subschemaConfig.executor = createTracedExecutor(subgraphName, booksSchema);
          break;
        case 'other-service':
          subschemaConfig.executor = createTracedExecutor(subgraphName, multiLocationMgmt);
          break;
        case 'authors':
          subschemaConfig.executor = createTracedExecutor(subgraphName, authorsSchema);
          break;
        default:
          throw new Error(`Unknown subgraph ${subgraphName}`);
      }
    },
  });
  const result = await normalizedExecutor({
    schema: gwSchema,
    document: parse(/* GraphQL */ `
      query {
        viewer {
          booksContainer {
            edges {
              cursor
              node {
                source {
                  # Book(upc=)
                  upc
                }
              }
            }
            pageInfo {
              endCursor
            }
          }
        }
      }
    `),
  });
  expect(result).toEqual({
    data: {
      viewer: {
        booksContainer: {
          edges: [
            { cursor: '1', node: { source: { upc: '1_upc' } } },
            { cursor: '2', node: { source: { upc: '2_upc' } } },
            { cursor: '3', node: { source: { upc: '3_upc' } } },
          ],
          pageInfo: { endCursor: '3' },
        },
      },
    },
  });
  expect(Object.keys(subgraphCallsMap)).toEqual(['other-service']);
  expect(subgraphCallsMap['other-service']?.length).toBe(1);
  subgraphCallsMap = {};
  const result2 = await normalizedExecutor({
    schema: gwSchema,
    document: parse(/* GraphQL */ `
      query {
        viewer {
          booksContainer {
            edges {
              cursor
              node {
                source {
                  # Book(upc=)
                  upc
                  author {
                    name
                  }
                }
              }
            }
            pageInfo {
              endCursor
            }
          }
        }
      }
    `),
  });
  expect(result2).toEqual({
    data: {
      viewer: {
        booksContainer: {
          edges: [
            {
              cursor: '1',
              node: { source: { upc: '1_upc', author: { name: 'John Doe' } } },
            },
            {
              cursor: '2',
              node: { source: { upc: '2_upc', author: { name: 'Jane Doe' } } },
            },
            { cursor: '3', node: { source: { upc: '3_upc', author: null } } },
          ],
          pageInfo: { endCursor: '3' },
        },
      },
    },
  });
});

it('nested recursive requirements', async () => {
  const inventory = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          colos: [Colo]
        }

        type Colo @key(fields: "id") {
          id: ID!
          cages: Cages
        }

        type Cages @key(fields: "id") @key(fields: "spatialId") {
          id: ID!
          spatialId: String
          number: Int!
          cabinets: [Cabinet]
        }

        type Cabinet @key(fields: "id") @key(fields: "spatialId") {
          id: ID!
          spatialId: String
          number: Int!
        }
      `),
      resolvers: {
        Query: {
          colos() {
            return [
              {
                id: '1',
              },
            ];
          },
        },
        Colo: {
          cages() {
            return {
              id: '1',
              number: 1,
              cabinets: [
                {
                  id: '1',
                  spatialId: '1',
                  number: 1,
                },
              ],
            };
          },
        },
      },
    },
  ]);

  const spatial = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Cabinet @key(fields: "spatialId") {
          id: ID
          spatialId: String
          spatialCabinet: SpatialCabinet
        }

        type SpatialCabinet {
          spatialId: String
        }
      `),
      resolvers: {
        Cabinet: {
          spatialCabinet() {
            return {
              spatialId: '1',
            };
          },
        },
      },
    },
  ]);

  const subgraphCalls: Record<string, number> = {};

  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas: {
      inventory,
      spatial,
    },
    onSubgraphExecute: subgraph => {
      subgraphCalls[subgraph] = (subgraphCalls[subgraph] || 0) + 1;
    },
  });

  expect(
    await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          colos {
            cages {
              id
              number
              cabinets {
                id
                number
                spatialCabinet {
                  spatialId
                }
              }
            }
          }
        }
      `),
    }),
  ).toEqual({
    data: {
      colos: [
        {
          cages: {
            cabinets: [
              {
                id: '1',
                number: 1,
                spatialCabinet: {
                  spatialId: '1',
                },
              },
            ],
            id: '1',
            number: 1,
          },
        },
      ],
    },
  });

  expect(subgraphCalls).toEqual({
    inventory: 1,
    spatial: 1,
  });
});

it('deduplicates the required fields from @key if they exists in the original query', async () => {
  const SUBGRAPHA = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          _: Boolean
        }
        type Book @key(fields: "upc otherUpc shop { id }") {
          upc: ID!
          otherUpc: ID!
          shop: Shop!
        }

        type Shop @key(fields: "id") {
          id: ID!
          name: String!
          location: Location!
        }

        type Location {
          address1: String
          city: String
          state: String
        }
      `),
      resolvers: {
        Book: {
          __resolveReference(reference: { upc: string; otherUpc: string; shop: { id: string } }) {
            return {
              upc: reference.upc,
              otherUpc: reference.otherUpc,
              shop: {
                id: reference.shop.id,
                name: 'The Great Shop',
                location: {
                  address1: 'Address 1',
                  city: 'City',
                  state: 'State',
                },
              },
            };
          },
        },
        Shop: {
          __resolveReference(reference: { id: string }) {
            return {
              id: reference.id,
              name: 'The Great Shop',
              location: {
                address1: 'Address 1',
                city: 'City',
                state: 'State',
              },
            };
          },
        },
      },
    },
  ]);

  const SUBGRAPHB = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Mutation {
          buyBook(input: BuyBookInput!): BuyBookPayload
        }

        input BuyBookInput {
          bookUpc: ID!
        }

        type BuyBookPayload {
          book: Book!
        }

        type Book @key(fields: "upc otherUpc shop { id }") {
          upc: ID!
          otherUpc: ID!
          shop: Shop!
        }

        type Shop @key(fields: "id") {
          id: ID!
        }
      `),
      resolvers: {
        Mutation: {
          buyBook(_, __) {
            return {
              book: {
                upc: 'order-upc',
                otherUpc: 'check-upc',
                shop: {
                  id: 'shop-id',
                },
              },
            };
          },
        },
      },
    },
  ]);

  const document = parse(/* GraphQL */ `
    mutation {
      buyBook(input: { bookUpc: "test" }) {
        book {
          upc
          otherUpc
          shop {
            id
            name
            location {
              address1
              city
              state
            }
          }
        }
      }
    }
  `);

  const subgraphCalls: {
    subgraphName: string;
    query: string;
  }[] = [];

  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas: {
      SUBGRAPHA,
      SUBGRAPHB,
    },
    onSubgraphExecute(subgraphName, executionRequest) {
      subgraphCalls.push({
        subgraphName,
        query: print(executionRequest.document),
      });
    },
  });

  const result = await normalizedExecutor({
    schema,
    document,
  });

  expect(result).toEqual({
    data: {
      buyBook: {
        book: {
          upc: 'order-upc',
          otherUpc: 'check-upc',
          shop: {
            id: 'shop-id',
            name: 'The Great Shop',
            location: {
              address1: 'Address 1',
              city: 'City',
              state: 'State',
            },
          },
        },
      },
    },
  });

  // Compare via print(parse(...)) so GraphQL 16/17 object-literal spacing matches.
  expect(subgraphCalls.length).toBe(2);

  expect(subgraphCalls[0]?.subgraphName).toBe('SUBGRAPHB');
  expect(print(parse(subgraphCalls[0]!.query))).toBe(
    print(
      parse(/* GraphQL */ `
        mutation {
          buyBook(input: { bookUpc: "test" }) {
            book {
              __typename
              upc
              otherUpc
              shop {
                __typename
                id
              }
            }
          }
        }
      `),
    ),
  );

  expect(subgraphCalls[1]?.subgraphName).toBe('SUBGRAPHA');
  // Concrete nested Location omits subgraph __typename (gateway stamps it);
  // matches Router QP lean entity selections.
  expect(print(parse(subgraphCalls[1]!.query))).toBe(
    print(
      parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            __typename
            ... on Shop {
              name
              location {
                address1
                city
                state
              }
            }
          }
        }
      `),
    ),
  );
});

describe('nested fields that are planned in more than one step', () => {
  // The first step plans the part of a nested field that its parent's subgraph asks
  // another one for, the last step plans the client selection. Whatever the first
  // step left out of an already planned field must still be fetched.
  const book = (n: number) => ({ __typename: 'Book', id: `b${n}` });
  const toy = (n: number) => ({ __typename: 'Toy', id: `t${n}` });
  const itemFields = {
    title: (item: { id: string }) => `title-${item.id}`,
    reviews: (item: { id: string }) => [{ id: `r-${item.id}`, of: item.id }],
    stock: (item: { id: string }) => Number(item.id.slice(1)) * 10,
  };
  const pick = (...names: Array<keyof typeof itemFields>) =>
    Object.fromEntries(names.map(name => [name, itemFields[name]]));
  const next = ({ of }: { of: string }) => {
    const n = Number(of.slice(1)) + 1;
    return n % 2 ? book(n) : toy(n);
  };
  const localSchemas = {
    CATALOG: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            items: [Item]
          }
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
        `),
        resolvers: {
          Query: { items: () => [book(1), toy(2)] },
          Book: pick('title'),
          Toy: pick('title'),
        },
      },
    ]),
    SOCIAL: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            reviews: [Review]
          }
          interface Item {
            id: ID!
          }
          union Thing = Book | Toy
          type Book implements Item @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Review {
            id: ID!
            item: Item
            thing: Thing
          }
        `),
        resolvers: {
          Book: pick('reviews'),
          Toy: pick('reviews'),
          Review: { item: next, thing: next },
        },
      },
    ]),
    STOCK: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Book @key(fields: "id") {
            id: ID!
            stock: Int
          }
          type Toy @key(fields: "id") {
            id: ID!
            stock: Int
          }
        `),
        resolvers: { Book: pick('stock'), Toy: pick('stock') },
      },
    ]),
  };

  let schema: GraphQLSchema;
  beforeAll(async () => {
    schema = await getStitchedSchemaFromLocalSchemas({ localSchemas });
  });

  // items: b1 and t2. The review of an item is about the item with the next number.
  const run = async (selection: string, variableValues?: Record<string, boolean>, rest = '') => {
    const variables = Object.keys(variableValues ?? {}).map(name => `$${name}: Boolean!`);
    const result: any = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query ${variables.length ? `(${variables.join(', ')})` : ''} {
          items {
            ... on Book {
              reviews {
                item {
                  title
                  ... on Toy {
                    reviews {
                      ${selection}
                    }
                  }
                }
              }
            }
          }
        }
        ${rest}
      `),
      variableValues,
    });
    expect(result.errors).toBeUndefined();
    return result.data.items[0].reviews[0].item.reviews[0];
  };

  it.each([
    [
      'a type condition on an interface',
      'item { title ... on Book { stock } }',
      { item: { title: 'title-b3', stock: 30 } },
    ],
    [
      'aliases',
      'item { name: title ... on Book { left: stock } }',
      { item: { name: 'title-b3', left: 30 } },
    ],
    [
      'a repeated field',
      'item { title } item { ... on Book { stock } }',
      { item: { title: 'title-b3', stock: 30 } },
    ],
    [
      'a fragment on the type itself',
      '... on Review { item { title } } item { ... on Book { stock } }',
      { item: { title: 'title-b3', stock: 30 } },
    ],
    [
      'one more level of the same field',
      'item { title ... on Book { reviews { item { title ... on Toy { stock } } } } }',
      { item: { title: 'title-b3', reviews: [{ item: { title: 'title-t4', stock: 40 } }] } },
    ],
  ])('fetches what is left with %s', async (_name, selection, expected) => {
    expect(await run(selection)).toEqual(expected);
  });

  it('fetches what is left with a named fragment', async () => {
    expect(
      await run(
        '...ReviewItem',
        undefined,
        /* GraphQL */ `
          fragment ReviewItem on Review {
            item {
              title
              ...Stock
            }
          }
          fragment Stock on Book {
            stock
          }
        `,
      ),
    ).toEqual({ item: { title: 'title-b3', stock: 30 } });
  });

  it('fetches what is left with a type condition on a union', async () => {
    const result: any = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          items {
            ... on Book {
              reviews {
                thing {
                  ... on Toy {
                    title
                    reviews {
                      item {
                        title
                        ... on Book {
                          stock
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data.items[0].reviews[0].thing).toEqual({
      title: 'title-t2',
      reviews: [{ item: { title: 'title-b3', stock: 30 } }],
    });
  });

  it.each([
    [
      { a: true, b: true },
      { title: 'title-b3', stock: 30, more: 30 },
    ],
    [
      { a: true, b: false },
      { title: 'title-b3', stock: 30 },
    ],
    [
      { a: false, b: true },
      { title: 'title-b3', more: 30 },
    ],
    [{ a: false, b: false }, { title: 'title-b3' }],
  ])('keeps two different @include conditions apart: %j', async (variables, item) => {
    expect(
      await run(
        'item { title ... on Book @include(if: $a) { stock } ... on Book @include(if: $b) { more: stock } }',
        variables,
      ),
    ).toEqual({ item });
  });
});

it('does not add extra key fields', async () => {
  const guest = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Guest @key(fields: "id") @key(fields: "authenticatedPhoneNumber") {
          id: ID!
          authenticatedPhoneNumber: String!
          # other fields...
        }

        type Query {
          guest(id: ID!): Guest
        }

        type Mutation {
          confirmGuest(input: ConfirmGuestInput!): ConfirmGuestPayload
        }

        union ConfirmGuestPayload = ConfirmGuestSuccess | ConfirmGuestFailure

        input ConfirmGuestInput {
          id: ID!
        }

        type ConfirmGuestSuccess {
          guest: Guest!
        }

        type ConfirmGuestFailure {
          reason: String!
        }
      `),
      resolvers: {
        Mutation: {
          confirmGuest(_, { input }: { input: { id: string } }) {
            return {
              __typename: 'ConfirmGuestSuccess',
              guest: {
                id: input.id,
                authenticatedPhoneNumber: new Error('Should not be called'),
              },
            };
          },
        },
      },
    },
  ]);
  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas: {
      guest,
    },
  });

  const document = parse(/* GraphQL */ `
    mutation confirmGuest($input: ConfirmGuestInput!) {
      confirmGuest(input: $input) {
        ... on ConfirmGuestSuccess {
          guest {
            id # Only requesting 'id'
            __typename
          }
        }
      }
    }
  `);
  const result = await normalizedExecutor({
    schema,
    document,
    variableValues: {
      input: {
        id: 'guest-id',
      },
    },
  });

  expect(result).toEqual({
    data: {
      confirmGuest: {
        guest: {
          id: 'guest-id',
          __typename: 'Guest',
        },
      },
    },
  });
});

it('does not resolve stub types', async () => {
  const usersSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.7", import: ["@key", "@shareable"])

        type Query {
          getUsers(userIds: [ID!]!): GetUsersResult!
        }

        union GetUsersResult = GetUsersSuccess | UserDoesNotExistError | UnexpectedError

        type GetUsersSuccess {
          users: [User!]!
        }

        type UserDoesNotExistError {
          message: String!
        }

        type UnexpectedError @shareable {
          message: String!
        }

        enum UserVisibility {
          PUBLIC
          PRIVATE
        }

        type User @key(fields: "id") {
          id: ID!
          name: String!
          isMe: Boolean!
          userVisibility: UserVisibility!
        }
      `),
      resolvers: {
        Query: {
          getUsers: (_: unknown, args: { userIds: string[] }) => {
            return {
              __typename: 'GetUsersSuccess',
              users: args.userIds.map(id => ({
                id,
                name: `User ${id}`,
                isMe: false,
                userVisibility: 'PUBLIC',
              })),
            };
          },
        },
        GetUsersResult: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename,
        },
        User: {
          __resolveReference: (ref: { id: string }) => {
            return {
              id: ref.id,
              name: `User ${ref.id}`,
              isMe: false,
              userVisibility: 'PUBLIC',
            };
          },
        },
      },
    },
  ]);
  const reviewsSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.7", import: ["@key"])

        type Query {
          _reviewsPlaceholder: String
        }

        type Rating @key(fields: "id") {
          id: ID!
          score: Int!
          maxScore: Int!
        }

        type Comment @key(fields: "id") {
          id: ID!
          text: String!
        }
      `),
      resolvers: {
        Query: { _reviewsPlaceholder: () => null },
        Rating: {
          __resolveReference: (ref: { id: string }) => {
            return { id: ref.id, score: 4, maxScore: 5 };
          },
        },
        Comment: {
          __resolveReference: (ref: { id: string }) => {
            return { id: ref.id, text: 'Great post!' };
          },
        },
      },
    },
  ]);
  const postsSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.7"
            import: ["@key", "@external", "@shareable", "@requires"]
          )

        type Query {
          _postsPlaceholder: String
        }

        enum UserVisibility {
          PUBLIC
          PRIVATE
        }

        type User @key(fields: "id") {
          id: ID!
          isMe: Boolean! @external
          userVisibility: UserVisibility! @external
          posts(input: PageInput): PostPage @requires(fields: "isMe userVisibility")
        }

        input PageInput {
          limit: Int
          cursor: String
        }

        type PostPage {
          items: [Post!]!
          currentPageToken: String
          nextPageToken: String
        }

        type Post @key(fields: "id") {
          id: ID!
          visibility: String!
          content: PostContent!
        }

        type PostContent {
          text: String
          createdAt: String
          meta: PostMeta
        }

        type PostMeta {
          rating: Rating
          commentWrapper: CommentWrapper
        }

        type CommentWrapper {
          comment: Comment
        }

        # WORKAROUND: Add "resolvable: false" to prevent the bug:
        #   @key(fields: "id", resolvable: false)

        type Rating @key(fields: "id") {
          id: ID!
        }

        type Comment @key(fields: "id") {
          id: ID!
        }

        type UnexpectedError @shareable {
          message: String!
        }
      `),
      resolvers: {
        Query: { _postsPlaceholder: () => null },
        User: {
          posts: () => {
            return {
              items: [
                {
                  id: 'post-1',
                  visibility: 'PUBLIC',
                  content: {
                    text: 'Hello world!',
                    createdAt: '2024-01-15',
                    meta: {
                      rating: { id: 'rating-1' },
                      commentWrapper: { comment: { id: 'comment-1' } },
                    },
                  },
                },
              ],
              currentPageToken: 'token-1',
              nextPageToken: null,
            };
          },
        },
      },
    },
  ]);
  const subgraphs = {
    users: usersSubgraph,
    reviews: reviewsSubgraph,
    posts: postsSubgraph,
  };
  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas: subgraphs,
  });

  const document = parse(/* GraphQL */ `
    query getPosts($forUser: ID!, $page: PageInput) {
      getUsers(userIds: [$forUser]) {
        __typename
        ... on GetUsersSuccess {
          users {
            __typename
            posts(input: $page) {
              __typename
              ...PostPageFragment
            }
          }
        }
        ...UserDoesNotExistErrorFragment
        ...UnexpectedErrorFragment
      }
    }

    fragment PostPageFragment on PostPage {
      __typename
      items {
        __typename
        ...PostFragment
      }
      currentPageToken
      nextPageToken
    }

    fragment PostFragment on Post {
      __typename
      id
      visibility
      content {
        __typename
        ...PostContentFragment
      }
    }

    fragment PostContentFragment on PostContent {
      __typename
      text
      createdAt
      meta {
        __typename
        rating {
          ...RatingFragment
        }
        commentWrapper {
          __typename
          comment {
            ...CommentFragment
          }
        }
      }
    }

    fragment RatingFragment on Rating {
      __typename
      id
      score
      maxScore
    }

    fragment CommentFragment on Comment {
      __typename
      id
      text
    }

    fragment UserDoesNotExistErrorFragment on UserDoesNotExistError {
      __typename
      message
    }

    fragment UnexpectedErrorFragment on UnexpectedError {
      __typename
      message
    }
  `);
  const variables = { forUser: 'user-123', page: { limit: 10 } };
  const result = await normalizedExecutor({
    schema,
    document,
    variableValues: variables,
  });

  expect(result).toEqual({
    data: {
      getUsers: {
        __typename: 'GetUsersSuccess',
        users: [
          {
            __typename: 'User',
            posts: {
              __typename: 'PostPage',
              currentPageToken: 'token-1',
              nextPageToken: null,
              items: [
                {
                  __typename: 'Post',
                  id: 'post-1',
                  visibility: 'PUBLIC',
                  content: {
                    __typename: 'PostContent',
                    text: 'Hello world!',
                    createdAt: '2024-01-15',
                    meta: {
                      __typename: 'PostMeta',
                      rating: {
                        __typename: 'Rating',
                        id: 'rating-1',
                        score: 4,
                        maxScore: 5,
                      },
                      commentWrapper: {
                        __typename: 'CommentWrapper',
                        comment: {
                          __typename: 'Comment',
                          id: 'comment-1',
                          text: 'Great post!',
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    },
  });
});

describe('entities that reenter through abstract types', () => {
  const REVIEWS = [
    { id: 'r1', authorId: 'u1', item: { __typename: 'Book', id: 'b1' } },
    { id: 'r2', authorId: 'u1', item: { __typename: 'Toy', id: 't1' } },
  ];
  const reviewsOf = ({ id }: { id: string }) => REVIEWS.filter(r => r.item.id === id);

  async function createSchema() {
    const social = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            socialVersion: String
          }
          type Review {
            id: ID!
            author: User
            item: Item
            subject: Subject
          }
          interface Item {
            id: ID!
            rating: Int
            reviews: [Review!]
          }
          union Subject = Book | Toy
          type Book implements Item @key(fields: "id") {
            id: ID!
            rating: Int
            reviews: [Review!]
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            rating: Int
            reviews: [Review!]
          }
          type User @key(fields: "id") {
            id: ID!
            reviews: [Review!]
          }
        `),
        resolvers: {
          Review: {
            author: (review: (typeof REVIEWS)[number]) => ({ id: review.authorId }),
            subject: (review: (typeof REVIEWS)[number]) => review.item,
          },
          Book: { rating: () => 5, reviews: reviewsOf },
          Toy: { rating: () => 3, reviews: reviewsOf },
          User: {
            reviews: ({ id }: { id: string }) => REVIEWS.filter(r => r.authorId === id),
          },
        },
      },
    ]);
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            book: Book
          }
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
        `),
        resolvers: {
          Query: { book: () => ({ id: 'b1' }) },
          Book: { title: ({ id }: { id: string }) => `title of ${id}` },
          Toy: { title: ({ id }: { id: string }) => `title of ${id}` },
        },
      },
    ]);
    const accounts = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            accountsVersion: String
          }
          type User @key(fields: "id") {
            id: ID!
            name: String
          }
        `),
        resolvers: { User: { name: ({ id }: { id: string }) => `name of ${id}` } },
      },
    ]);
    return getStitchedSchemaFromLocalSchemas({
      localSchemas: { social, catalog, accounts },
    });
  }

  async function run(query: string) {
    return normalizedExecutor({ schema: await createSchema(), document: parse(query) });
  }

  it('keeps interface fields and reads the fields other subgraphs own', async () => {
    const result = await run(/* GraphQL */ `
      {
        book {
          reviews {
            author {
              name
              reviews {
                item {
                  rating
                  reviews {
                    id
                    author {
                      name
                    }
                  }
                  ... on Book {
                    title
                  }
                  ... on Toy {
                    title
                  }
                }
              }
            }
          }
        }
      }
    `);
    expect(result).toEqual({
      data: {
        book: {
          reviews: [
            {
              author: {
                name: 'name of u1',
                reviews: [
                  {
                    item: {
                      rating: 5,
                      reviews: [{ id: 'r1', author: { name: 'name of u1' } }],
                      title: 'title of b1',
                    },
                  },
                  {
                    item: {
                      rating: 3,
                      reviews: [{ id: 'r2', author: { name: 'name of u1' } }],
                      title: 'title of t1',
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    });
  });

  it('keeps union member fields and reads the fields other subgraphs own', async () => {
    const result = await run(/* GraphQL */ `
      {
        book {
          reviews {
            author {
              name
              reviews {
                subject {
                  ... on Book {
                    title
                    reviews {
                      id
                    }
                  }
                  ... on Toy {
                    rating
                    reviews {
                      author {
                        name
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    `);
    expect(result).toEqual({
      data: {
        book: {
          reviews: [
            {
              author: {
                name: 'name of u1',
                reviews: [
                  { subject: { title: 'title of b1', reviews: [{ id: 'r1' }] } },
                  { subject: { rating: 3, reviews: [{ author: { name: 'name of u1' } }] } },
                ],
              },
            },
          ],
        },
      },
    });
  });

  const REVIEW_AUTHOR = 'reviews { author { name } }';
  it.each([
    ['next to the nested entity', `item { title ${REVIEW_AUTHOR} }`],
    ['after the nested entity', `item { ${REVIEW_AUTHOR} title }`],
    ['inside a fragment on the interface', `item { ... on Item { title ${REVIEW_AUTHOR} } }`],
    ['in another selection of the same field', `item { title } item { ${REVIEW_AUTHOR} }`],
    [
      'next to a nested entity inside concrete fragments',
      `item { title ... on Book { ${REVIEW_AUTHOR} } ... on Toy { ${REVIEW_AUTHOR} } }`,
    ],
  ])('reads an interface field another subgraph owns %s', async (_, item) => {
    const result = await run(`{ book { reviews { author { name reviews { ${item} } } } } }`);
    const reviews = [{ author: { name: 'name of u1' } }];
    expect(result).toEqual({
      data: {
        book: {
          reviews: [
            {
              author: {
                name: 'name of u1',
                reviews: [
                  { item: { title: 'title of b1', reviews } },
                  { item: { title: 'title of t1', reviews } },
                ],
              },
            },
          ],
        },
      },
    });
  });

  it('reads aliased fields and a third level below an interface field another subgraph owns', async () => {
    const result = await run(/* GraphQL */ `
      {
        book {
          reviews {
            author {
              name
              reviews {
                item {
                  t: title
                  r: reviews {
                    a: author {
                      n: name
                      reviews {
                        item {
                          title
                          reviews {
                            author {
                              name
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    `);
    const inner = ['b1', 't1'].map(id => ({
      item: { title: `title of ${id}`, reviews: [{ author: { name: 'name of u1' } }] },
    }));
    expect(result).toEqual({
      data: {
        book: {
          reviews: [
            {
              author: {
                name: 'name of u1',
                reviews: ['b1', 't1'].map(id => ({
                  item: { t: `title of ${id}`, r: [{ a: { n: 'name of u1', reviews: inner } }] },
                })),
              },
            },
          ],
        },
      },
    });
  });

  it('plans no second fetch for fields the first one returns', async () => {
    const document = parse(/* GraphQL */ `
      {
        book {
          reviews {
            item {
              title
              ... on Book {
                reviews {
                  item {
                    title
                    ... on Toy {
                      rating
                    }
                  }
                }
              }
            }
          }
        }
      }
    `);
    const { plan } = buildQueryPlan(await createSchema(), getOperationAST(document)!, {});
    const subgraphs = plan.nodes.map(node => 'subschema' in node && node.subschema.name);
    expect(subgraphs).toEqual(['CATALOG', 'SOCIAL', 'CATALOG']);
  });
});

describe('nested entities with fields their subgraph does not own', () => {
  const REVIEWS = [
    { id: 'r1', author: 'u1', item: { __typename: 'Book', id: 'b1' } },
    { id: 'r2', author: 'u2', item: { __typename: 'Toy', id: 't1' } },
  ];
  const titleOf = ({ id }: { id: string }) => `title of ${id}`;
  const reviewsOfItem = ({ id }: { id: string }) => REVIEWS.filter(r => r.item.id === id);

  async function run(query: string, variableValues?: Record<string, unknown>) {
    const social = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@provides"]
            )
          type Query {
            socialVersion: String
          }
          interface Item {
            id: ID!
            reviews: [Review!]
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            reviews: [Review!]
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            title: String @external
            reviews: [Review!]
          }
          type Review @key(fields: "id") {
            id: ID!
            author: User
            item: Item
            box: Box @provides(fields: "owner { nick } item { ... on Toy { title } }")
          }
          type Box {
            owner: User
            item: Item
          }
          type User @key(fields: "id") {
            id: ID!
            text: String
            nick: String @external
            reviews: [Review!]
          }
        `),
        resolvers: {
          Review: {
            author: (review: (typeof REVIEWS)[number]) => ({ id: review.author }),
            box: (review: (typeof REVIEWS)[number]) => ({
              owner: { id: review.author, nick: `nick of ${review.author}` },
              item:
                review.item.__typename === 'Toy'
                  ? { ...review.item, title: titleOf(review.item) }
                  : review.item,
            }),
          },
          Book: { reviews: reviewsOfItem },
          Toy: { reviews: reviewsOfItem },
          User: {
            text: ({ id }: { id: string }) => `text of ${id}`,
            reviews: ({ id }: { id: string }) => REVIEWS.filter(r => r.author === id),
          },
        },
      },
    ]);
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          type Query {
            items: [Item]
            toy: Toy
          }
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
            title: String @shareable
          }
        `),
        resolvers: {
          Query: { items: () => REVIEWS.map(r => r.item), toy: () => REVIEWS[1]!.item },
          Book: { title: titleOf },
          Toy: { title: titleOf },
        },
      },
    ]);
    const accounts = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          type Query {
            me: User
          }
          type User @key(fields: "id") {
            id: ID!
            nick: String @shareable
            name: String
            friend: User
          }
        `),
        resolvers: {
          Query: { me: () => ({ id: 'u1' }) },
          User: {
            nick: ({ id }: { id: string }) => `nick of ${id}`,
            name: ({ id }: { id: string }) => `name of ${id}`,
            friend: ({ id }: { id: string }) => ({ id: id === 'u1' ? 'u2' : 'u1' }),
          },
        },
      },
    ]);
    const scores = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            scoresVersion: String
          }
          type User @key(fields: "id") {
            id: ID!
            score: Int
          }
        `),
        resolvers: { User: { score: ({ id }: { id: string }) => (id === 'u1' ? 1 : 2) } },
      },
    ]);
    const fetches: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { social, catalog, accounts, scores },
      onSubgraphExecute: name => {
        fetches.push(name.toLowerCase());
      },
    });
    const result = await normalizedExecutor({ schema, document: parse(query), variableValues });
    return { result, fetches };
  }

  it('reads a title that only some types provide below a value type', async () => {
    const { result } = await run(
      '{ items { reviews { author { score reviews { box { item { title } } } } } } }',
    );
    const authorOf = (score: number, title: string) => ({
      reviews: [{ author: { score, reviews: [{ box: { item: { title } } }] } }],
    });
    expect(result).toEqual({
      data: { items: [authorOf(1, 'title of b1'), authorOf(2, 'title of t1')] },
    });
  });

  it('reads a field on a user and on a friend of the same user', async () => {
    const { result } = await run('{ me { reviews { author { friend { score } score } } } }');
    expect(result).toEqual({
      data: { me: { reviews: [{ author: { friend: { score: 2 }, score: 1 } }] } },
    });
  });

  it('reads a field on a user and on a friend one level deeper', async () => {
    const { result } = await run(
      '{ me { reviews { author { reviews { author { friend { score } score } } } } } }',
    );
    const reviews = [{ author: { friend: { score: 2 }, score: 1 } }];
    expect(result).toEqual({ data: { me: { reviews: [{ author: { reviews } }] } } });
  });

  it('reads fields of a friend from the subgraph that does not have friends', async () => {
    const { result } = await run('{ me { reviews { author { friend { reviews { id } } } } } }');
    expect(result).toEqual({
      data: { me: { reviews: [{ author: { friend: { reviews: [{ id: 'r2' }] } } }] } },
    });
  });

  it('does not fetch a field that is provided below a value type', async () => {
    const { result, fetches } = await run('{ toy { reviews { box { owner { nick } } } } }');
    expect(result).toEqual({
      data: { toy: { reviews: [{ box: { owner: { nick: 'nick of u2' } } }] } },
    });
    expect(fetches).toEqual(['catalog', 'social']);
  });

  it.each([
    ['without a type', '... { name } ... { text }'],
    ['on the type of the field', '... on User { name } ... on User { text }'],
    ['nested in each other', '... { ... { name } ... { text } }'],
    ['with a condition', '... @include(if: $yes) { name } ... { text }'],
    ['next to a plain field', '... { name } text'],
  ])('reads fields of two subgraphs in fragments %s', async (_, author) => {
    const { result } = await run(
      `query ($yes: Boolean = true) { toy { reviews { author { ${author} } } } }`,
      { yes: true },
    );
    expect(result).toEqual({
      data: { toy: { reviews: [{ author: { name: 'name of u2', text: 'text of u2' } }] } },
    });
  });

  it.each([true, false])('keeps a key that is only selected conditionally: %s', async on => {
    const { result } = await run(
      `query ($on: Boolean!) {
        toy { reviews { author { name ...Key @include(if: $on) } } }
        items { reviews { author { id @include(if: $on) score } } }
      }
      fragment Key on User { id }`,
      { on },
    );
    const key = (id: string) => (on ? { id } : {});
    expect(result).toEqual({
      data: {
        toy: { reviews: [{ author: { name: 'name of u2', ...key('u2') } }] },
        items: [
          { reviews: [{ author: { score: 1, ...key('u1') } }] },
          { reviews: [{ author: { score: 2, ...key('u2') } }] },
        ],
      },
    });
  });

  it.each([true, false])(
    'reads a field that a conditional named fragment selects too: %s',
    async on => {
      const { result } = await run(
        `query ($on: Boolean!) {
          toy { reviews { author { friend { ... on User { score } } ...Friend @include(if: $on) } } }
        }
        fragment Friend on User { friend { id } }`,
        { on },
      );
      const friend = { score: 1, ...(on && { id: 'u1' }) };
      expect(result).toEqual({ data: { toy: { reviews: [{ author: { friend } }] } } });
    },
  );
});

it('keeps the keys of a nested entity that has several keys', async () => {
  const subgraph = (typeDefs: string, resolvers: Record<string, any>) =>
    buildSubgraphSchema([{ typeDefs: parse(typeDefs), resolvers }]);
  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas: {
      catalog: subgraph(
        /* GraphQL */ `
          type Query {
            product: Product
          }
          type Product @key(fields: "id") {
            id: ID!
          }
        `,
        { Query: { product: () => ({ id: 'p1' }) } },
      ),
      reviews: subgraph(
        /* GraphQL */ `
          type Product @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Review {
            author: User
          }
          type User @key(fields: "id") @key(fields: "email") {
            id: ID!
            email: ID!
          }
        `,
        {
          Product: {
            reviews: () => ['1', '2'].map(n => ({ author: { id: `u${n}`, email: `e${n}` } })),
          },
        },
      ),
      accounts: subgraph(
        /* GraphQL */ `
          type User @key(fields: "id") @key(fields: "email") {
            id: ID!
            email: ID!
            name: String
          }
        `,
        {
          User: {
            name: ({ id, email }: { id?: string; email?: string }) =>
              `name ${(id ?? email)!.slice(1)}`,
          },
        },
      ),
    },
  });
  const result = await normalizedExecutor({
    schema,
    document: parse('{ product { reviews { author { name } } } }'),
  });
  expect(result).toEqual({
    data: {
      product: { reviews: [{ author: { name: 'name 1' } }, { author: { name: 'name 2' } }] },
    },
  });
});

describe('entity fetches to one subgraph that wait for different fetches', () => {
  const subgraph = (typeDefs: string, resolvers: Record<string, any>) =>
    buildSubgraphSchema([{ typeDefs: parse(typeDefs), resolvers }]);
  const localSchemas = {
    social: subgraph(
      /* GraphQL */ `
        type Query {
          me: User
        }
        type User @key(fields: "id") {
          id: ID!
          reviews: [Review]
        }
        type Review {
          book: Book
        }
        type Book @key(fields: "id") {
          id: ID!
        }
      `,
      {
        Query: { me: () => ({ id: 'u1' }) },
        User: { reviews: () => [{ book: { id: 'b1' } }, { book: { id: 'b2' } }] },
      },
    ),
    accounts: subgraph(
      /* GraphQL */ `
        type User @key(fields: "id") {
          id: ID!
          employer: Company!
          formerEmployer: Company
        }
        type Company @key(fields: "id") {
          id: ID!
        }
      `,
      { User: { employer: () => ({ id: 'c1' }), formerEmployer: () => null } },
    ),
    catalog: subgraph(
      /* GraphQL */ `
        type Book @key(fields: "id") {
          id: ID!
          isbn: String
        }
        type Company @key(fields: "id") {
          id: ID!
          brand: String
        }
      `,
      {
        Book: { isbn: ({ id }: { id: string }) => `isbn of ${id}` },
        Company: { brand: ({ id }: { id: string }) => `brand of ${id}` },
      },
    ),
    stock: subgraph(
      /* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.3"
            import: ["@key", "@external", "@requires"]
          )
        type Book @key(fields: "id") {
          id: ID!
          isbn: String @external
          stock: Int
          shelf: String @requires(fields: "isbn")
        }
        type Company @key(fields: "id") {
          id: ID!
          warehouse: String
        }
      `,
      {
        Book: {
          __resolveReference(book: { id?: string }) {
            if (!book.id) {
              throw new Error('Book without an id');
            }
            return book;
          },
          stock: ({ id }: { id: string }) => Number(id.slice(1)) * 10,
          shelf: ({ isbn }: { isbn: string }) => `shelf of ${isbn}`,
        },
        Company: { warehouse: ({ id }: { id: string }) => `warehouse of ${id}` },
      },
    ),
  };

  const executeWith = (schema: GraphQLSchema) =>
    (({ document, variables: variableValues }) =>
      normalizedExecutor({ schema, document, variableValues })) as Executor;

  async function run(
    query: string,
    variables?: Record<string, any>,
    executorFor: (schema: GraphQLSchema) => Executor = executeWith,
  ) {
    const requests: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onSubgraphExecute: name => requests.push(name),
    });
    const result = await executorFor(schema)({ document: parse(query), variables });
    return { result, requests };
  }

  it.each([
    ['execute', executeWith],
    ['getBackboneExecutorBySchema', getBackboneExecutorBySchema],
  ])(
    'sends them in one request when the later fetch has entities (%s)',
    async (_name, executorFor) => {
      const { result, requests } = await run(
        /* GraphQL */ `
          {
            me {
              employer {
                warehouse
              }
              reviews {
                book {
                  stock
                }
              }
            }
          }
        `,
        undefined,
        executorFor,
      );
      expect(result).toEqual({
        data: {
          me: {
            employer: { warehouse: 'warehouse of c1' },
            reviews: [{ book: { stock: 10 } }, { book: { stock: 20 } }],
          },
        },
      });
      expect(requests).toEqual(['social', 'accounts', 'stock']);
    },
  );

  it.each([
    ['execute', executeWith],
    ['getBackboneExecutorBySchema', getBackboneExecutorBySchema],
  ])(
    'does not wait when the later fetch is unlikely to have entities (%s)',
    async (_name, executorFor) => {
      const order: string[] = [];
      const schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas: {
          ...localSchemas,
          accounts: subgraph(
            /* GraphQL */ `
              type User @key(fields: "id") {
                id: ID!
                employer: Company!
                formerEmployer: Company
              }
              type Company @key(fields: "id") {
                id: ID!
              }
            `,
            {
              User: {
                employer: () => ({ id: 'c1' }),
                formerEmployer: async () => {
                  await new Promise(resolve => setTimeout(resolve, 40));
                  order.push('accounts');
                  return null;
                },
              },
            },
          ),
          stock: subgraph(
            /* GraphQL */ `
              type Book @key(fields: "id") {
                id: ID!
                stock: Int
              }
              type Company @key(fields: "id") {
                id: ID!
                warehouse: String
              }
            `,
            {
              Book: {
                stock: ({ id }: { id: string }) => {
                  order.push('stock');
                  return Number(id.slice(1)) * 10;
                },
              },
              Company: { warehouse: ({ id }: { id: string }) => `warehouse of ${id}` },
            },
          ),
        },
      });
      const result = await executorFor(schema)({
        document: parse(/* GraphQL */ `
          {
            me {
              formerEmployer {
                warehouse
              }
              reviews {
                book {
                  stock
                }
              }
            }
          }
        `),
      });
      expect(result).toEqual({
        data: {
          me: {
            formerEmployer: null,
            reviews: [{ book: { stock: 10 } }, { book: { stock: 20 } }],
          },
        },
      });
      expect(order.indexOf('stock')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('stock')).toBeLessThan(order.indexOf('accounts'));
    },
  );

  it('keeps them separate when a fetch that needs one of them would start later', async () => {
    const { result, requests } = await run(/* GraphQL */ `
      {
        me {
          employer {
            brand
          }
          reviews {
            book {
              shelf
            }
          }
        }
      }
    `);
    expect(result).toEqual({
      data: {
        me: {
          employer: { brand: 'brand of c1' },
          reviews: [
            { book: { shelf: 'shelf of isbn of b1' } },
            { book: { shelf: 'shelf of isbn of b2' } },
          ],
        },
      },
    });
    // `shelf` needs `isbn` from catalog, which must not wait for accounts.
    expect(requests.filter(name => name === 'catalog')).toHaveLength(2);
    expect(requests).toHaveLength(5);
  });

  it.each([
    [true, [{ book: { stock: 10 } }, { book: { stock: 20 } }], 4],
    [false, [{ book: {} }, { book: {} }], 3],
  ])(
    'keeps them separate when only one has a condition ($a: %s)',
    async (a, reviews, requestCount) => {
      const { result, requests } = await run(
        /* GraphQL */ `
          query ($a: Boolean!) {
            me {
              employer {
                warehouse
              }
              reviews {
                book {
                  stock @include(if: $a)
                }
              }
            }
          }
        `,
        { a },
      );
      expect(result).toEqual({
        data: { me: { employer: { warehouse: 'warehouse of c1' }, reviews } },
      });
      expect(requests).toHaveLength(requestCount);
    },
  );

  it.each([
    { name: 'execute', executorFor: executeWith },
    { name: 'getBackboneExecutorBySchema', executorFor: getBackboneExecutorBySchema },
  ])('sends only the ones that are needed ($name)', async ({ executorFor }) => {
    const query = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        me {
          employer {
            id
          }
          employer @include(if: $a) {
            warehouse
          }
          reviews {
            book {
              id
            }
          }
          reviews @include(if: $b) {
            book {
              stock
            }
          }
        }
      }
    `;
    for (const [a, b, expected] of [
      [true, true, ['social', 'accounts', 'stock']],
      [true, false, ['social', 'accounts', 'stock']],
      // `stock` does not wait for accounts when `warehouse` is excluded.
      [false, true, ['social', 'stock', 'accounts']],
      [false, false, ['social', 'accounts']],
    ] as const) {
      const { result, requests } = await run(query, { a, b }, executorFor);
      expect(result).toEqual({
        data: {
          me: {
            employer: { id: 'c1', ...(a ? { warehouse: 'warehouse of c1' } : {}) },
            reviews: [1, 2].map(n => ({
              book: { id: `b${n}`, ...(b ? { stock: n * 10 } : {}) },
            })),
          },
        },
      });
      expect(requests).toEqual(expected);
    }
  });

  it.each([
    ['execute', executeWith],
    ['getBackboneExecutorBySchema', getBackboneExecutorBySchema],
  ])('leaves out an entity without a key (%s)', async (_name, executorFor) => {
    const query = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        me {
          employer {
            warehouse
          }
          reviews {
            book {
              __typename
              ... on Book @include(if: $a) {
                id
                stock @include(if: $b)
              }
            }
          }
        }
      }
    `;
    const { result, requests } = await run(query, { a: false, b: true }, executorFor);
    expect(result).toEqual({
      data: {
        me: {
          employer: { warehouse: 'warehouse of c1' },
          reviews: [{ book: { __typename: 'Book' } }, { book: { __typename: 'Book' } }],
        },
      },
    });
    expect(requests).toEqual(['social', 'accounts', 'stock']);
  });

  it.each([
    ['execute', executeWith],
    ['getBackboneExecutorBySchema', getBackboneExecutorBySchema],
  ])('sends nothing when no entity has a key (%s)', async (_name, executorFor) => {
    const query = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        me {
          formerEmployer {
            warehouse
          }
          reviews {
            book {
              __typename
              ... on Book @include(if: $a) {
                id
                stock @include(if: $b)
              }
            }
          }
        }
      }
    `;
    const { result, requests } = await run(query, { a: false, b: true }, executorFor);
    expect(result).toEqual({
      data: {
        me: {
          formerEmployer: null,
          reviews: [{ book: { __typename: 'Book' } }, { book: { __typename: 'Book' } }],
        },
      },
    });
    expect(requests).toEqual(['social', 'accounts']);
  });
});
