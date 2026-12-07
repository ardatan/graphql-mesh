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

describe('resolveTo json-result-selection', () => {
  it('packs classic keysArg alongside non-batch JSON sourceArgs', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locale: String): [Author!]!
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
            return (args.ids as string[]).map((id: string) => ({
              id,
              name: `${id}:${args.locale ?? ''}`,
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
        { name: 'Authors', schema: authorsSchema, executor: createDefaultExecutor(authorsSchema) },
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
              keyField: "authorId"
              keysArg: "ids"
              valueKeyField: "id"
              sourceArgs: "locale: $context.locale"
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
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document, context: { locale: 'de' } });
    expect(res.errors).toBeUndefined();
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(expect.arrayContaining(['a1', 'a2']));
    expect(received[0]?.locale).toBe('de');
  });

  it('fetches source fields required by JSON resultSelection', async () => {
    const profilesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          profile(id: ID!): Profile
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          profile: (_root, { id }) => ({ id, displayName: `DN-${id}` }),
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
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'p1' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Profiles',
          schema: profilesSchema,
          executor: createDefaultExecutor(profilesSchema),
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
          author: Profile
            @resolveTo(
              sourceName: "Profiles"
              sourceTypeName: "Query"
              sourceFieldName: "profile"
              sourceArgs: "id: $this.authorId"
              resultSelection: "name: displayName"
            )
        }
        type Profile {
          id: ID!
          name: String!
          displayName: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      const printed = JSON.stringify(hop.selectionSet ?? hop.rootField?.selectionSet);
      expect(printed).toMatch(/displayName/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { name: 'DN-p1' } },
    });
  });
});
