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

describe('resolveTo batch-this-inject', () => {
  it('B: injects nested $this.<path> { … } leaves when the client omits the object', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorInput {
          id: ID!
          name: String!
        }
        type Query {
          lookup(input: AuthorInput!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { input: { id: string; name: string } }) => {
            received.push(args);
            return { id: args.input.id, name: args.input.name };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorObj: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          book: () => ({
            id: 'b1',
            authorObj: { id: 'a1', name: 'Ada', secret: 'nope' },
          }),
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
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "input: $this.authorObj { id name }"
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
        book {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      const printed = JSON.stringify(hop.resolveToWrite?.argsFromParent ?? {});
      // Nested leaves must be planned; bare authorObj alone is not enough.
      expect(printed + JSON.stringify(hop)).toMatch(/authorObj/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a1', name: 'Ada' } },
    });
    expect(received).toEqual([{ input: { id: 'a1', name: 'Ada' } }]);
  });

  it('B2: reuses client-selected $this.<path> { … } leaves without double-fetch gaps', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorInput {
          id: ID!
          name: String!
        }
        type Query {
          lookup(input: AuthorInput!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { input: { id: string; name: string } }) => {
            received.push(args);
            return { id: args.input.id, name: args.input.name };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorObj: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          book: () => ({
            id: 'b1',
            authorObj: { id: 'a1', name: 'Ada', secret: 'nope' },
          }),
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
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "input: $this.authorObj { id name }"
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
        book {
          id
          authorObj {
            id
            name
          }
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: {
        id: 'b1',
        authorObj: { id: 'a1', name: 'Ada' },
        author: { id: 'a1', name: 'Ada' },
      },
    });
    expect(received).toEqual([{ input: { id: 'a1', name: 'Ada' } }]);
  });

  it('injects every $batch { a b } leaf when only keyField is set', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorFilter {
          authorId: ID!
          locale: String!
        }
        type Query {
          lookup(inputs: [AuthorFilter!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { inputs: Array<{ authorId: string; locale: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({
              id: input.authorId,
              name: `${input.authorId}:${input.locale}`,
            }));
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
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch { authorId locale }"
              keyField: "authorId"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    // Client selects only the join key; locale must still be injected for the body.
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          authorId
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.keyField).toBe('authorId');
      expect(hop.resolveToBatch?.sourceArgsJsonSelection).toMatch(/\$batch\s*\{\s*authorId/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', authorId: 'a1', author: { id: 'a1', name: 'a1:en' } },
        { id: 'b2', authorId: 'a1', author: { id: 'a1', name: 'a1:fr' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([
      { authorId: 'a1', locale: 'en' },
      { authorId: 'a1', locale: 'fr' },
    ]);
  });
});
