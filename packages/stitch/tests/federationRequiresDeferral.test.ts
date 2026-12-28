import { execute, Kind, parse, print, stripIgnoredCharacters } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { pickEntityListDocument } from '../src/backbone/entityListDocument.js';
import { getBackboneExecutorBySchema, stitchSchemas } from '../src/index.js';

/**
 * Mirrors schema-stitching examples/federation-to-stitching-sdl:
 * Product.acceptsNewReviews @requires(fields: "unitsInStock") must not resolve
 * on a User `_entities` node. Reviews should see product { upc } first; a later
 * Product merge node supplies { upc, unitsInStock } for the computed field.
 */
describe('federation @requires deferral across shared _entities', () => {
  const { stitchingDirectivesTransformer } = stitchingDirectives();

  const products = [
    { upc: '1', name: 'iPhone', unitsInStock: 7 },
    { upc: '2', name: 'Apple Watch', unitsInStock: 0 },
  ];
  const reviews = [
    { id: '1', userId: '1', productUpc: '1', body: 'Love it!' },
    { id: '2', userId: '1', productUpc: '2', body: 'Too expensive.' },
  ];
  const users = [{ id: '1', username: '@ada' }];

  function resolveEntities(
    representations: Array<Record<string, any>>,
    byTypename: Record<string, (ref: Record<string, any>) => any>,
  ) {
    return representations.map(ref => {
      const resolve = byTypename[ref.__typename];
      return resolve ? resolve(ref) : ref;
    });
  }

  function buildFederationSubschema(
    typeDefs: string,
    resolvers: Record<string, any>,
    entityResolvers: Record<string, (ref: Record<string, any>) => any>,
  ) {
    const sdl = federationToStitchingSDL(typeDefs);
    return {
      schema: makeExecutableSchema({
        typeDefs: sdl,
        resolvers: {
          ...resolvers,
          Query: {
            ...resolvers.Query,
            _entities: (_: unknown, { representations }: { representations: any[] }) =>
              resolveEntities(representations, entityResolvers),
          },
        },
      }),
    };
  }

  const productsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type Product @key(fields: "upc") {
        upc: ID!
        name: String
        unitsInStock: Int
      }
      type Query {
        product(upc: ID!): Product
      }
    `,
    {
      Query: {
        product: (_: unknown, { upc }: { upc: string }) => products.find(p => p.upc === upc),
      },
    },
    {
      Product: ref => {
        const found = products.find(p => p.upc === ref.upc);
        return found ? { ...ref, ...found } : ref;
      },
    },
  );

  const reviewsSeenParents: Array<Record<string, unknown>> = [];
  const reviewsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type Review @key(fields: "id") {
        id: ID!
        body: String!
        author: User
        product: Product
      }
      extend type User @key(fields: "id") {
        id: ID! @external
        reviews: [Review]
      }
      extend type Product @key(fields: "upc") {
        acceptsNewReviews: Boolean @requires(fields: "unitsInStock")
        upc: ID! @external
        unitsInStock: Int @external
        tag: String
      }
      type Query {
        review(id: ID!): Review
      }
    `,
    {
      Review: {
        author: (review: { userId: string }) => ({ __typename: 'User', id: review.userId }),
        product: (review: { productUpc: string }) => ({
          __typename: 'Product',
          upc: review.productUpc,
        }),
      },
      Product: {
        tag: (product: { upc?: string }) => `label-${product.upc ?? '?'}`,
        acceptsNewReviews: (product: { unitsInStock?: number }) => {
          reviewsSeenParents.push({ ...product });
          return (product.unitsInStock ?? 0) > 0;
        },
      },
      User: {
        reviews: (user: { id: string }) => reviews.filter(r => r.userId === user.id),
      },
      Query: {
        review: (_: unknown, { id }: { id: string }) => reviews.find(r => r.id === id),
      },
    },
    {
      Review: ref => reviews.find(r => r.id === ref.id) ?? ref,
      User: ref => {
        const found = users.find(u => u.id === ref.id);
        return found ? { ...ref, ...found } : ref;
      },
      Product: ref => {
        reviewsSeenParents.push({ ...ref });
        return ref;
      },
    },
  );

  const accountsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type User @key(fields: "id") {
        id: ID!
        username: String
      }
      type Query {
        user(id: ID!): User
      }
    `,
    {
      Query: {
        user: (_: unknown, { id }: { id: string }) => users.find(u => u.id === id),
      },
    },
    {
      User: ref => users.find(u => u.id === ref.id) ?? ref,
    },
  );

  const schema = stitchSchemas({
    subschemaConfigTransforms: [stitchingDirectivesTransformer],
    subschemas: [accountsSubschema, productsSubschema, reviewsSubschema],
  });

  beforeEach(() => {
    reviewsSeenParents.length = 0;
  });

  it('resolves acceptsNewReviews only after unitsInStock is on the Product representation', async () => {
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            username
            reviews {
              body
              product {
                upc
                name
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        username: '@ada',
        reviews: [
          {
            body: 'Love it!',
            product: {
              upc: '1',
              name: 'iPhone',
              acceptsNewReviews: true,
            },
          },
          {
            body: 'Too expensive.',
            product: {
              upc: '2',
              name: 'Apple Watch',
              acceptsNewReviews: false,
            },
          },
        ],
      },
    });

    // acceptsNewReviews must see unitsInStock on the Product representation
    // (Product `_entities` node), not a bare `{ upc }` from a User node.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents.length).toBeGreaterThanOrEqual(2);
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });

  it('keeps Product merge keys when only acceptsNewReviews is selected under reviews', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { acceptsNewReviews: true } },
          { product: { acceptsNewReviews: false } },
        ],
      },
    });
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps real Product upc when the client aliases upc onto another field', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                upc: tag
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { upc: 'label-1', acceptsNewReviews: true } },
          { product: { upc: 'label-2', acceptsNewReviews: false } },
        ],
      },
    });
    // Follow-up must use identity upc (1/2), not the aliased tag labels.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });

  it.each([
    ['the key', 'upc'],
    ['a @requires input', 'unitsInStock'],
  ])('returns a field of another subgraph that takes the name of %s', async (_, alias) => {
    const result = await execute({
      schema,
      document: parse(`{ review(id: "1") { product { ${alias}: name acceptsNewReviews } } }`),
    });

    expect(result).toEqual({
      data: { review: { product: { [alias]: 'iPhone', acceptsNewReviews: true } } },
    });
  });

  it('does not treat a client __stitch_key_* alias as the injected Product key', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                __stitch_key_upc_0: tag
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { __stitch_key_upc_0: 'label-1', acceptsNewReviews: true } },
          { product: { __stitch_key_upc_0: 'label-2', acceptsNewReviews: false } },
        ],
      },
    });
    // Planner still injects real upc; client alias must not replace it.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });
});

describe('entity lists of merged fetches', () => {
  const { stitchingDirectivesTransformer } = stitchingDirectives();
  type Ref = Record<string, any>;
  let stockRequests: ExecutionRequest[] = [];
  let subgraphErrors: unknown[] = [];

  function requireInput(book: Ref, input: string) {
    if (!(input in book)) {
      throw new Error(`Book ${book.id} has no ${input}`);
    }
    return `${input}-${book[input]}`;
  }

  function subschema(typeDefs: string, resolvers: Record<string, any>, merge?: any) {
    const schema = makeExecutableSchema({ typeDefs, resolvers });
    const executor = createDefaultExecutor(schema);
    return {
      schema,
      merge,
      executor: async (request: ExecutionRequest) => {
        if ('strict' in (resolvers.Book ?? {})) {
          stockRequests.push(request);
          // Answer after the other subgraphs, so a value written to the wrong
          // entity is not hidden by a later correct one.
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const result = (await executor(request)) as ExecutionResult;
        subgraphErrors.push(...(result.errors ?? []));
        return result;
      },
    };
  }

  function federationSubschema(typeDefs: string, resolvers: Record<string, any>, load?: any) {
    return subschema(federationToStitchingSDL(typeDefs), {
      ...resolvers,
      Query: {
        ...resolvers.Query,
        _entities: (_: unknown, { representations }: { representations: Ref[] }) =>
          representations.map(ref => (load ? load(ref) : ref)),
      },
    });
  }

  const load = ({ id }: Ref) => ({
    __typename: 'Book',
    id,
    isbn: `i${id}`,
    region: `r${id}`,
    title: `t${id}`,
  });
  const link = (id: string) => () => ({ __typename: 'Book', id });

  const createCatalog = (loadBook: (ref: Ref) => Ref) =>
    federationSubschema(
      /* GraphQL */ `
        type Book @key(fields: "id") {
          id: ID!
          isbn: String
          region: String
          title: String
        }
        type Query {
          book: Book
        }
      `,
      { Query: { book: () => loadBook({ id: '0' }) } },
      loadBook,
    );
  const social = federationSubschema(
    /* GraphQL */ `
      type Book @key(fields: "id") {
        id: ID!
        related: Book
        sequel: Book
        prequel: Book
        twin: Book
        series: [Book]
        none: Book
      }
      type Query {
        social: String
      }
    `,
    {
      Book: {
        related: link('1'),
        sequel: link('2'),
        prequel: link('3'),
        twin: link('1'),
        series: () => [link('3')(), null, link('4')()],
        none: () => null,
      },
    },
  );
  const stockResolvers = {
    strict: (book: Ref) => requireInput(book, 'isbn'),
    loose: (book: Ref) => requireInput(book, 'isbn'),
    zone: (book: Ref) => requireInput(book, 'region'),
    stock: (book: Ref, { plus = 0 }: { plus?: number }) => Number(book.id) * 10 + plus,
    sold: (book: Ref) => Number(book.id) + 100,
  };
  const createStock = (book: Record<string, any>) =>
    federationSubschema(
      /* GraphQL */ `
        type Book @key(fields: "id") {
          id: ID!
          isbn: String @external
          region: String @external
          strict: String! @requires(fields: "isbn")
          loose: String @requires(fields: "isbn")
          zone: String! @requires(fields: "region")
          stock(plus: Int): Int
          sold: Int
        }
        type Query {
          stock: String
        }
      `,
      { Book: book },
    );

  const createKeyedStock = (book: Record<string, any>) =>
    subschema(
      /* GraphQL */ `
        input BookKey {
          id: ID!
          isbn: String
          region: String
        }
        type Book {
          id: ID!
          strict: String!
          loose: String
          zone: String!
          stock(plus: Int): Int
          sold: Int
        }
        type Query {
          booksByKey(keys: [BookKey!]!): [Book]!
        }
      `,
      {
        Book: book,
        Query: {
          booksByKey: (_: unknown, { keys }: { keys: Ref[] }) => {
            if (!keys.length) {
              throw new Error('booksByKey needs a key');
            }
            return [...keys].reverse();
          },
        },
      },
      {
        Book: {
          selectionSet: '{ id }',
          fieldName: 'booksByKey',
          key: ({ id, isbn, region }: Ref) => ({
            id,
            ...(isbn === undefined ? {} : { isbn }),
            ...(region === undefined ? {} : { region }),
          }),
          argsFromKeys: (keys: readonly Ref[]) => ({ keys }),
          valuesFromResults: (books: Ref[], keys: readonly Ref[]) =>
            keys.map((_, index) => books[books.length - 1 - index]),
          fields: {
            strict: { selectionSet: '{ isbn }', computed: true },
            loose: { selectionSet: '{ isbn }', computed: true },
            zone: { selectionSet: '{ region }', computed: true },
          },
        },
      },
    );

  const schemaWith = (stockSubschema: any, catalog = createCatalog(load)) =>
    stitchSchemas({
      subschemaConfigTransforms: [stitchingDirectivesTransformer],
      subschemas: [catalog, social, stockSubschema],
    });
  const schemas = {
    _entities: schemaWith(createStock(stockResolvers)),
    'custom merge field': schemaWith(createKeyedStock(stockResolvers)),
  };

  function listVariables(request: ExecutionRequest): Ref[][] {
    return Object.values(request.variables ?? {}).filter(Array.isArray);
  }
  const idsOf = (lists: Ref[][]) => lists.map(list => list.map(ref => ref.id).sort()).sort();

  beforeEach(() => {
    stockRequests = [];
    subgraphErrors = [];
  });

  const cases = [
    {
      name: 'non-null @requires field next to a plain field',
      query: '{ book { related { strict } sequel { stock } } }',
      book: { related: { strict: 'isbn-i1' }, sequel: { stock: 20 } },
      lists: [['1'], ['2']],
    },
    {
      name: 'nullable @requires field next to a plain field',
      query: '{ book { related { loose } sequel { stock } } }',
      book: { related: { loose: 'isbn-i1' }, sequel: { stock: 20 } },
      lists: [['1'], ['2']],
    },
    {
      name: 'entities inside a list',
      query: '{ book { series { strict } sequel { stock } } }',
      book: { series: [{ strict: 'isbn-i3' }, null, { strict: 'isbn-i4' }], sequel: { stock: 20 } },
      lists: [['2'], ['3', '4']],
    },
    {
      name: 'three groups',
      query: '{ book { related { strict } sequel { x: stock } prequel { x: sold } } }',
      book: { related: { strict: 'isbn-i1' }, sequel: { x: 20 }, prequel: { x: 103 } },
      lists: [['1'], ['2', '3']],
    },
    {
      name: 'the same entity in two groups',
      query: '{ book { related { strict } twin { stock } } }',
      book: { related: { strict: 'isbn-i1' }, twin: { stock: 10 } },
      lists: [['1'], ['1']],
    },
    {
      name: 'a group without entities',
      query: '{ book { none { strict } sequel { stock } } }',
      book: { none: null, sequel: { stock: 20 } },
      lists: [['2']],
    },
    {
      name: 'one alias for two fields',
      query: '{ book { related { x: stock } sequel { x: sold } } }',
      book: { related: { x: 10 }, sequel: { x: 102 } },
      lists: [['1', '2']],
    },
    {
      name: 'one alias for two @requires fields with the same input',
      query: '{ book { related { x: strict } sequel { x: loose } } }',
      book: { related: { x: 'isbn-i1' }, sequel: { x: 'isbn-i2' } },
      lists: [['1'], ['2']],
    },
    {
      name: 'an alias that another subgraph answers for one entity',
      query: '{ book { related { x: stock } sequel { x: title sold } } }',
      book: { related: { x: 10 }, sequel: { x: 't2', sold: 102 } },
      lists: [['1', '2']],
    },
    {
      name: 'different @requires fields that need the same input',
      query: '{ book { related { strict } sequel { loose } } }',
      book: { related: { strict: 'isbn-i1' }, sequel: { loose: 'isbn-i2' } },
      lists: [['1'], ['2']],
    },
    {
      name: 'the same non-null @requires field next to another field with the same input',
      query: '{ book { related { x: strict } sequel { strict loose } } }',
      book: { related: { x: 'isbn-i1' }, sequel: { strict: 'isbn-i2', loose: 'isbn-i2' } },
      lists: [['1', '2']],
    },
    {
      name: 'plain fields and aliases that never clash',
      query: '{ book { related { x: stock(plus: 1) } sequel { sold } } }',
      book: { related: { x: 11 }, sequel: { sold: 102 } },
      lists: [['1', '2']],
    },
  ];

  describe.each(Object.keys(schemas) as Array<keyof typeof schemas>)('%s', schemaName => {
    const schema = schemas[schemaName];
    it.each(cases)('$name', async ({ query, book, lists }) => {
      const document = parse(query);
      const runs = [
        () => execute({ schema, document }),
        () => getBackboneExecutorBySchema(schema)({ document, context: {} }),
      ];
      for (const run of runs) {
        stockRequests = [];
        const result: any = await run();
        expect(JSON.parse(JSON.stringify(result))).toEqual({ data: { book } });
        expect(subgraphErrors).toEqual([]);
        expect(stockRequests).toHaveLength(1);
        expect(idsOf(listVariables(stockRequests[0]!))).toEqual(lists);
      }
    });
  });

  it.each([
    { name: '_entities', create: createStock },
    { name: 'custom merge field', create: createKeyedStock },
  ])('runs a non-null @requires field only where it is selected ($name)', async ({ create }) => {
    const strictIds: string[] = [];
    const schema = schemaWith(
      create({
        ...stockResolvers,
        strict: ({ id, isbn }: Ref) => {
          strictIds.push(id);
          if (isbn == null) {
            throw new Error(`strict failed for ${id}`);
          }
          return `strict-${isbn}`;
        },
        loose: ({ isbn }: Ref) => `loose-${isbn}`,
      }),
      createCatalog(ref => ({ ...load(ref), isbn: ref.id === '2' ? null : `i${ref.id}` })),
    );
    const document = parse('{ book { related { y: strict } sequel { z: loose sold } } }');
    for (const run of [
      () => execute({ schema, document }),
      () => getBackboneExecutorBySchema(schema)({ document, context: {} }),
    ]) {
      stockRequests = [];
      expect(JSON.parse(JSON.stringify(await run()))).toEqual({
        data: { book: { related: { y: 'strict-i1' }, sequel: { z: 'loose-null', sold: 102 } } },
      });
      expect(stockRequests).toHaveLength(1);
    }
    expect(strictIds).toEqual(['1', '1']);
  });

  it.each([
    { name: 'on the field', gated: 'strict @include(if: $on)' },
    { name: 'on an inline fragment', gated: '... @include(if: $on) { strict }' },
    { name: 'on a fragment spread', gated: '...Strict @include(if: $on)' },
    { name: 'nested', gated: '... @skip(if: $off) { strict @include(if: $on) }' },
    { name: 'on two occurrences', gated: 'strict @include(if: $on) strict @skip(if: $off)' },
  ])('keeps a non-null @requires field behind its condition $name', async ({ gated }) => {
    const strictIds: string[] = [];
    const schema = schemaWith(
      createStock({
        ...stockResolvers,
        strict: ({ id, isbn }: Ref) => {
          strictIds.push(id);
          if (isbn == null) {
            throw new Error(`strict failed for ${id}`);
          }
          return `strict-${isbn}`;
        },
        loose: ({ isbn }: Ref) => `loose-${isbn}`,
      }),
      createCatalog(ref => ({ ...load(ref), isbn: ref.id === '2' ? null : `i${ref.id}` })),
    );
    const document = parse(
      `query ($on: Boolean!, $off: Boolean!) {
        book { related { strict } sequel { ${gated} loose } }
      } ${gated.includes('...Strict') ? 'fragment Strict on Book { strict }' : ''}`,
    );
    const run = (on: boolean): any =>
      getBackboneExecutorBySchema(schema)({
        document,
        variables: { on, off: !on },
        context: {},
      });
    expect(await run(false)).toEqual({
      data: { book: { related: { strict: 'strict-i1' }, sequel: { loose: 'loose-null' } } },
    });
    expect(strictIds).toEqual(['1']);
    expect((await run(true)).data).toEqual({
      book: { related: { strict: 'strict-i1' }, sequel: null },
    });
  });

  it.each([
    { input: 'isbn @include(if: $a)', field: 'strict', condition: '@include(if: $b)' },
    { input: 'isbn @include(if: $a)', field: 'loose', condition: '' },
    { input: '... @include(if: $a) { isbn }', field: 'strict', condition: '@include(if: $b)' },
    { input: 'isbn @include(if: $a) isbn @skip(if: $b)', field: 'loose', condition: '' },
  ])('loads the input of $field despite `$input`', async ({ input, field, condition }) => {
    const document = parse(
      `query ($a: Boolean!, $b: Boolean!) {
        book { related { id @include(if: $b) ${input} ${field} ${condition} } }
      }`,
    );
    for (const schema of Object.values(schemas)) {
      const executor = getBackboneExecutorBySchema(schema);
      expect(await executor({ document, variables: { a: false, b: true }, context: {} })).toEqual({
        data: { book: { related: { id: '1', [field]: 'isbn-i1' } } },
      });
      expect(await executor({ document, variables: { a: true, b: true }, context: {} })).toEqual({
        data: { book: { related: { id: '1', isbn: 'i1', [field]: 'isbn-i1' } } },
      });
    }
    expect(subgraphErrors).toEqual([]);
  });

  it('loads the input of a @requires field behind nested conditions', async () => {
    const schema = stitchSchemas({
      subschemaConfigTransforms: [stitchingDirectivesTransformer],
      subschemas: [
        createCatalog(load),
        social,
        createStock(stockResolvers),
        federationSubschema(
          `type Book @key(fields: "id") {
            id: ID! loose: String @external copy: String @requires(fields: "loose")
          } type Query { copy: String }`,
          { Book: { copy: (book: Ref) => requireInput(book, 'loose') } },
        ),
      ],
    });
    for (const fields of [
      '... @include(if: $on) { copy @include(if: $also) }',
      '... @include(if: $on) { loose @include(if: $also) copy @include(if: $also) }',
      'loose @skip(if: $on) copy @include(if: $also)',
    ]) {
      const result: any = await getBackboneExecutorBySchema(schema)({
        document: parse(`query ($on: Boolean!, $also: Boolean!) {
          root: book { ${fields} } book { related { ${fields} } }
        }`),
        variables: { on: true, also: true },
        context: {},
      });
      expect(result.errors).toBeUndefined();
      expect(result.data.root.copy).toBe('loose-isbn-i0');
      expect(result.data.book.related.copy).toBe('loose-isbn-i1');
    }
  });

  it('loads a field that a fragment with a condition adds to an object', async () => {
    const result = await getBackboneExecutorBySchema(schemas._entities)({
      document: parse(`query ($on: Boolean!) {
        book { related {
          sequel { prequel { stock } }
          ... on Book @include(if: $on) { sequel { prequel { title } } }
        } }
      }`),
      variables: { on: true },
      context: {},
    });
    expect(result).toEqual({
      data: { book: { related: { sequel: { prequel: { stock: 30, title: 't3' } } } } },
    });
  });

  it('shares a list between fields behind the same condition', async () => {
    const result = await getBackboneExecutorBySchema(schemas._entities)({
      document: parse(`query ($on: Boolean!) {
        book {
          related { strict @include(if: $on) loose }
          sequel { ... @include(if: $on) { strict } loose }
        }
      }`),
      variables: { on: true },
      context: {},
    });
    expect(result).toEqual({
      data: {
        book: {
          related: { strict: 'isbn-i1', loose: 'isbn-i1' },
          sequel: { strict: 'isbn-i2', loose: 'isbn-i2' },
        },
      },
    });
    expect(stockRequests.map(request => idsOf(listVariables(request)))).toEqual([[['1', '2']]]);
  });

  it('separates one field with different arguments', async () => {
    const result: any = await getBackboneExecutorBySchema(schemas._entities)({
      document: parse('{ book { related { stock(plus: 1) } sequel { stock(plus: 2) sold } } }'),
      context: {},
    });
    expect(result).toEqual({
      data: { book: { related: { stock: 11 }, sequel: { stock: 22, sold: 102 } } },
    });
    expect(stockRequests).toHaveLength(1);
    expect(idsOf(listVariables(stockRequests[0]!))).toEqual([['1'], ['2']]);
  });

  it('keeps client variables apart from entity list variables', async () => {
    const run = getBackboneExecutorBySchema(schemas._entities);
    const result: any = await run({
      document: parse(/* GraphQL */ `
        query Q($representations_0: Int) {
          book {
            related {
              strict
            }
            sequel {
              stock(plus: $representations_0)
            }
          }
        }
      `),
      variables: { representations_0: 5 },
      context: {},
    });
    expect(result).toEqual({
      data: { book: { related: { strict: 'isbn-i1' }, sequel: { stock: 25 } } },
    });
    expect(stripIgnoredCharacters(print(stockRequests[0]!.document))).toMatchInlineSnapshot(
      `"query Q($_stitch_representations_0:[_Any!]!$representations_1:[_Any!]!$representations_0:Int){_e0:_entities(representations:$_stitch_representations_0){...on Book{__typename strict}}_e1:_entities(representations:$representations_1){...on Book{__typename stock(plus:$representations_0)}}}"`,
    );
  });

  it('reports a failing @requires field only for the member that selects it', async () => {
    const failing = federationSubschema(
      /* GraphQL */ `
        type Book @key(fields: "id") {
          id: ID!
          isbn: String @external
          strict: String! @requires(fields: "isbn")
          stock: Int
        }
        type Query {
          stock: String
        }
      `,
      {
        Book: {
          stock: stockResolvers.stock,
          strict: () => {
            throw new Error('strict failed');
          },
        },
      },
    );
    const result: any = await getBackboneExecutorBySchema(schemaWith(failing))({
      document: parse('{ book { related { strict } twin { stock } } }'),
      context: {},
    });
    expect(result.data).toEqual({ book: { related: null, twin: { stock: 10 } } });
    expect(result.errors.map(({ message, path }: any) => ({ message, path }))).toEqual([
      { message: 'strict failed', path: ['book', 'related', 'strict'] },
    ]);
  });

  describe('errors of rows that valuesFromResults cannot identify', () => {
    const schemaFailingFor = (...ids: string[]) =>
      schemaWith(
        createKeyedStock({
          ...stockResolvers,
          strict: (book: Ref) => {
            if (ids.includes(book.id)) {
              throw new Error(`strict failed for ${book.id}`);
            }
            return stockResolvers.strict(book);
          },
        }),
      );
    // `info` turns the lean wire off, and `@include` turns compiled batches off.
    const runners = [
      { runner: 'lean', request: {}, include: '' },
      { runner: 'compiled', request: { info: {} as any }, include: '' },
      { runner: 'raw', request: { info: {} as any }, include: ' @include(if: $on)' },
    ];
    const run = async (
      schema: ReturnType<typeof schemaWith>,
      selection: string,
      { request, include }: (typeof runners)[number],
    ) => {
      stockRequests = [];
      const result: any = await getBackboneExecutorBySchema(schema)({
        document: parse(
          `query ${include && '($on: Boolean!)'} { book { ${include ? selection.replaceAll(/strict|loose/g, field => field + include) : selection} } }`,
        ),
        variables: include ? { on: true } : {},
        context: {},
        ...request,
      });
      expect(stockRequests).toHaveLength(1);
      return result.errors.map(({ message, path }: any) => ({ message, path }));
    };

    it.each(runners)('reports the entity of the only null row ($runner)', async runner => {
      expect(
        await run(schemaFailingFor('2'), 'related { x: loose } sequel { x: strict }', runner),
      ).toEqual([
        {
          message: 'strict failed for 2',
          path: ['book', 'sequel', 'x'],
        },
      ]);
      expect(
        await run(schemaFailingFor('3'), 'series { strict } sequel { stock }', runner),
      ).toEqual([
        {
          message: 'strict failed for 3',
          path: ['book', 'series', 0, 'strict'],
        },
      ]);
    });

    it.each(runners)('does not guess between several null rows ($runner)', async runner => {
      const errors = await run(
        schemaFailingFor('2', '3'),
        'related { x: loose } sequel { x: strict } prequel { x: strict }',
        runner,
      );
      expect(errors).toEqual(
        runner.runner === 'lean'
          ? [
              { message: 'strict failed for 3', path: ['_e1', 0, 'x'] },
              { message: 'strict failed for 2', path: ['_e1', 1, 'x'] },
              {
                message: 'Cannot return null for non-nullable field Book.strict.',
                path: ['book', 'sequel', 'x'],
              },
              {
                message: 'Cannot return null for non-nullable field Book.strict.',
                path: ['book', 'prequel', 'x'],
              },
            ]
          : [
              { message: 'strict failed for 3', path: ['_e1', 0, 'x'] },
              { message: 'strict failed for 2', path: ['_e1', 1, 'x'] },
            ],
      );
    });
  });

  it('plans each fragment table of a shared operation node', async () => {
    const run = getBackboneExecutorBySchema(schemas._entities);
    const [operation, ...fragments] = parse(/* GraphQL */ `
      {
        book {
          related {
            x: stock
          }
          sequel {
            ...Sequel
          }
        }
      }
      fragment Sequel on Book {
        x: stock
      }
      fragment Sequel on Book {
        x: sold
      }
    `).definitions;
    const results = [];
    for (const fragment of fragments) {
      results.push(
        await run({
          document: { kind: Kind.DOCUMENT, definitions: [operation!, fragment] },
          context: {},
        }),
      );
    }
    expect(results).toEqual([
      { data: { book: { related: { x: 10 }, sequel: { x: 20 } } } },
      { data: { book: { related: { x: 10 }, sequel: { x: 102 } } } },
    ]);
    expect(stockRequests.map(request => idsOf(listVariables(request)))).toEqual([
      [['1', '2']],
      [['1', '2']],
    ]);
  });

  it('keeps a limited number of documents for batches with empty lists', () => {
    const lists = Array.from({ length: 8 }, (_, index) => ({
      responseKey: `_e${index}`,
      variableName: `keys_${index}`,
      aliasIndices: [index],
    }));
    const document = parse(
      `query (${lists.map(list => `$${list.variableName}: [ID!]!`).join()}) {
        ${lists.map(list => `${list.responseKey}: books(keys: $${list.variableName}) { id }`).join('\n')}
      }`,
    );
    const pick = (mask: number) =>
      pickEntityListDocument(
        document,
        lists.filter((_, index) => mask & (1 << index)),
      );
    const first = pick(1);
    expect(pick(1)).toBe(first);
    for (let mask = 2; mask < 255; mask++) {
      expect(pick(mask)).toBe(pick(mask));
    }
    const again = pick(1);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});
