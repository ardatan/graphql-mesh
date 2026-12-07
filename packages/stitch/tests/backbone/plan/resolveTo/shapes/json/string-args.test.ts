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

describe('resolveTo json-string-args', () => {
  it('plans and executes @resolveTo string sourceArgs JSONSelection', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const itemsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          profile(id: ID!, locale: String): ProfilePayload
        }
        type ProfilePayload {
          items: [Profile!]!
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          profile: (_root, args) => {
            receivedArgs.push(args);
            return {
              items: [{ id: args.id, displayName: `${args.id}:${args.locale}` }],
              meta: { version: 1 },
            };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'p9' }),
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
          name: 'Profiles',
          schema: itemsSchema,
          executor: createDefaultExecutor(itemsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar JSONSelection
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          result: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Profile
            @resolveTo(
              sourceName: "Profiles"
              sourceTypeName: "Query"
              sourceFieldName: "profile"
              sourceArgs: """
              {
                id: $this.authorId
                locale: $context.locale
              }
              """
              result: "items.0"
            )
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          authorId
          author {
            id
            displayName
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/id:\s*\$this\.authorId/);
      expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(hop.resolveToWrite?.resultPath).toBe('items.0');
      expect(hop.resolveToWrite?.argsFromParent).toEqual({ id: 'authorId' });
      expect(
        applyResolveToJsonSelection(hop.resolveToWrite!.sourceArgsJsonSelection!, {
          root: { authorId: 'p9' },
          args: {},
          context: { locale: 'de' },
          env: {},
        }),
      ).toEqual({ id: 'p9', locale: 'de' });
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, {
      document,
      context: { locale: 'de' },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', authorId: 'p9', author: { id: 'p9', displayName: 'p9:de' } },
    });
    expect(receivedArgs).toEqual([{ id: 'p9', locale: 'de' }]);
  });

  it('plans and executes @resolveTo $batch in sourceArgs', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args) => {
            received.push(args);
            return (args.ids as string[]).map((id: string) => ({ id, name: id.toUpperCase() }));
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
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              valueKeyField: "id"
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
          authorId
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.sourceArgsJsonSelection).toMatch(/\$batch\.authorId/);
      expect(hop.resolveToBatch?.keyField).toBe('authorId');
      expect(hop.resolveToBatch?.keysArg).toBeUndefined();
      expect(hop.resolveToBatch?.valueKeyField).toBe('id');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', authorId: 'a1', author: { id: 'a1', name: 'A1' } },
        { id: 'b2', authorId: 'a2', author: { id: 'a2', name: 'A2' } },
      ],
    });
    expect(received.length).toBe(1);
    expect(received[0]?.ids).toEqual(expect.arrayContaining(['a1', 'a2']));
  });
});
