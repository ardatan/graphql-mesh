import { parse } from 'graphql';
import { RESOLVE_TO_DIRECTIVE_SDL } from '@graphql-mesh/utils';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import {
  buildStitchPlan,
  getBackboneExecutorBySchema,
} from '../../../../../../../src/backbone/index';
import {
  inferResolveToValueKeyField,
  joinKeyLeafName,
  singleFieldEntityKeyName,
} from '../../../../../../../src/backbone/plan/resolveTo/valueKey';
import { stitchSchemas } from '../../../../../../../src/stitchSchemas';
import { exec, findResolveToHop } from '../../helpers';

describe('resolveTo valueKeyField infer from @key', () => {
  it('joinKeyLeafName takes the last dotted segment', () => {
    expect(joinKeyLeafName('authorId')).toBe('authorId');
    expect(joinKeyLeafName('profile.id')).toBe('id');
    expect(joinKeyLeafName(undefined)).toBeUndefined();
  });

  it('singleFieldEntityKeyName accepts Federation fields and stitch selectionSet', () => {
    const fed = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
        type Author @key(fields: "id") {
          id: ID!
          name: String!
        }
        type Query {
          _empty: String
        }
      `,
    });
    expect(singleFieldEntityKeyName(fed.getType('Author')!, fed)).toBe('id');

    const stitchKey = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(selectionSet: String!) on OBJECT
        type Product @key(selectionSet: "{ sku }") {
          sku: ID!
          name: String!
        }
        type Query {
          _empty: String
        }
      `,
    });
    expect(singleFieldEntityKeyName(stitchKey.getType('Product')!, stitchKey)).toBe('sku');

    const composite = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Book @key(fields: "id locale") {
          id: ID!
          locale: String!
        }
        type Query {
          _empty: String
        }
      `,
    });
    expect(singleFieldEntityKeyName(composite.getType('Book')!, composite)).toBeUndefined();

    const multi = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Book @key(fields: "id") @key(fields: "upc") {
          id: ID!
          upc: ID!
        }
        type Query {
          _empty: String
        }
      `,
    });
    expect(singleFieldEntityKeyName(multi.getType('Book')!, multi)).toBeUndefined();
  });

  it('inferResolveToValueKeyField prefers explicit valueKeyField', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Author @key(fields: "id") {
          id: ID!
        }
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
      `,
    });
    expect(
      inferResolveToValueKeyField({
        explicit: 'sku',
        keyField: 'id',
        sourceSchema: schema,
        sourceTypeName: 'Query',
        sourceFieldName: 'authors',
      }),
    ).toBe('sku');
  });

  it('plans valueKeyField from @key when keyField leaf matches', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author @key(fields: "id") {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            // Deliberately reverse order so positional rematch would fail.
            [...args.ids].reverse().map(id => ({ id, name: `A:${id}` })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: 'a1' }, { id: 'a2' }],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_DIRECTIVE_SDL}
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "id"
              keysArg: "ids"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author', 'Book');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.valueKeyField).toBe('id');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'a1', author: { name: 'A:a1' } },
        { id: 'a2', author: { name: 'A:a2' } },
      ],
    });
  });

  it('does not infer when join key leaf differs from @key (sku vs id)', async () => {
    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Query {
          productsBySkus(skus: [ID!]!): [Product!]!
        }
        type Product @key(fields: "id") {
          id: ID!
          sku: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          // Same order as keys: positional works; keyed-by-id against sku would not.
          productsBySkus: (_root, args: { skus: string[] }) =>
            args.skus.map((sku, i) => ({ id: `id-${i}`, sku, name: `P:${sku}` })),
        },
      },
    });
    const searchSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          results: [SearchResult!]!
        }
        type SearchResult {
          sku: ID!
        }
      `,
      resolvers: {
        Query: {
          results: () => [{ sku: 's1' }, { sku: 's2' }],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Search', schema: searchSchema, executor: createDefaultExecutor(searchSchema) },
        {
          name: 'Products',
          schema: productsSchema,
          executor: createDefaultExecutor(productsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_DIRECTIVE_SDL}
        extend type SearchResult {
          product: Product
            @resolveTo(
              sourceName: "Products"
              sourceTypeName: "Query"
              sourceFieldName: "productsBySkus"
              keyField: "sku"
              keysArg: "skus"
            )
        }
        type Product {
          id: ID!
          sku: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        results {
          sku
          product {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'product', 'SearchResult');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.valueKeyField).toBeUndefined();
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      results: [
        { sku: 's1', product: { name: 'P:s1' } },
        { sku: 's2', product: { name: 'P:s2' } },
      ],
    });
  });

  it('infers via @is linking keysArg to the entity @key field', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        directive @lookup on FIELD_DEFINITION
        directive @is(field: String!) on ARGUMENT_DEFINITION
        type Query {
          authors(authorIds: [ID!]! @is(field: "id")): [Author!]! @lookup
        }
        type Author @key(fields: "id") {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { authorIds: string[] }) =>
            [...args.authorIds].reverse().map(id => ({ id, name: `A:${id}` })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_DIRECTIVE_SDL}
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "authorId"
              keysArg: "authorIds"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author', 'Book');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.valueKeyField).toBe('id');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { name: 'A:a1' } },
        { id: 'b2', author: { name: 'A:a2' } },
      ],
    });
  });

  it('keeps explicit valueKeyField over a matching @key', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author @key(fields: "id") {
          id: ID!
          publicId: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, publicId: `pub-${id}`, name: `A:${id}` })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: 'a1' }],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_DIRECTIVE_SDL}
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "id"
              keysArg: "ids"
              valueKeyField: "publicId"
            )
        }
        type Author {
          id: ID!
          publicId: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author', 'Book');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.valueKeyField).toBe('publicId');
    }
  });
});
