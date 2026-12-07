import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../../src/backbone/execute/resolveTo/write';
import { buildStitchPlan, getBackboneExecutorBySchema } from '../../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../../src/stitchSchemas';
import { exec, findResolveToHop, makeTargetSchema } from '../helpers';

describe('resolveTo batch-valuekey', () => {
  it('keeps multi-field $batch parents distinct when valueKeyField is set', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author!]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            received.push(args);
            return args.ids.map((id: string, i: number) => {
              const locale = args.locales[i]!;
              return { id, locale, name: `${id}:${locale}` };
            });
          },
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
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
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
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          locale
          author {
            id
            locale
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        {
          id: 'b1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          locale: 'fr',
          author: { id: 'a1', locale: 'fr', name: 'a1:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a1']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('matches unique multi-field $batch keys by valueKeyField under reordering', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author!]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            received.push(args);
            // Return rows in reverse order; unique ids must still map correctly.
            return args.ids
              .map((id: string, i: number) => {
                const locale = args.locales[i]!;
                return { id, locale, name: `${id}:${locale}` };
              })
              .reverse();
          },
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
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a2', locale: 'fr' },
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
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          locale
          author {
            id
            locale
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        {
          id: 'b1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          locale: 'fr',
          author: { id: 'a2', locale: 'fr', name: 'a2:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a2']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('errors when multi-field $batch duplicate keys get too few rows', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            // Only the second composite parent gets a row.
            return [{ id: args.ids[1]!, locale: args.locales[1]!, name: 'only-fr' }];
          },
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
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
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
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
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
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors?.length).toBeGreaterThan(0);
    expect(res.errors?.some(e => /too few items for duplicate join keys/i.test(e.message))).toBe(
      true,
    );
  });

  it('errors when multi-field $batch duplicate keys get too many rows', async () => {
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
        type Query {
          books: [Book!]!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
          ],
        },
      },
    });
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author]!
        }
      `,
      resolvers: {
        Query: {
          // Three same-key rows for two composite parents: ambiguous.
          authors: () => [
            { id: 'a1', locale: 'en', name: 'EN-1' },
            { id: 'a1', locale: 'en', name: 'EN-2' },
            { id: 'a1', locale: 'fr', name: 'FR' },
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
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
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
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors?.length).toBeGreaterThan(0);
    expect(res.errors?.some(e => /too many items for duplicate join keys/i.test(e.message))).toBe(
      true,
    );
  });
});
