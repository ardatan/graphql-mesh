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

describe('resolveTo batch-identity', () => {
  it('keeps JSON $batch parents distinct when join key matches but other mapped fields differ', async () => {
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
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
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
          authorId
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
          authorId: 'a1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          authorId: 'a1',
          locale: 'fr',
          author: { id: 'a1', locale: 'fr', name: 'a1:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a1']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('BatchFetch JSON resultSelection fetches mapped remote fields', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, displayName: `DN-${id}` })),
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
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          resultSelection: JSONSelection
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              resultSelection: "name: displayName"
            )
        }
        type Author {
          id: ID!
          name: String!
          displayName: String!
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
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      const printed = JSON.stringify(
        hop.resolveToBatch?.rootField?.selectionSet ?? hop.aliases?.[0]?.selectionSet,
      );
      expect(printed).toMatch(/displayName/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { name: 'DN-a1' } },
        { id: 'b2', author: { name: 'DN-a2' } },
      ],
    });
  });

  it('BatchFetch dotted resultSelection wraps the remote selection', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [AuthorPayload!]!
        }
        type AuthorPayload {
          data: AuthorData!
        }
        type AuthorData {
          author: Author!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            args.ids.map(id => ({ data: { author: { id, name: `N-${id}` } } })),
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
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          resultSelection: JSONSelection
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              resultSelection: "data.author"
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
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      const printed = JSON.stringify(
        hop.resolveToBatch?.rootField?.selectionSet ?? hop.aliases?.[0]?.selectionSet,
      );
      expect(printed).toMatch(/"value":"data"/);
      expect(printed).toMatch(/"value":"author"/);
      expect(hop.resolveToBatch?.resultSelection).toBe('data.author');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { name: 'N-a1' } },
        { id: 'b2', author: { name: 'N-a2' } },
      ],
    });
  });
});
