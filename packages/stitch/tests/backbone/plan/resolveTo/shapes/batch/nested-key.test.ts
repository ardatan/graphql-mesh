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

describe('resolveTo batch-nested-key', () => {
  it('injects nested $batch.<path> { … } leaves for batch body args', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorRef {
          id: ID!
          name: String!
        }
        type Query {
          lookup(inputs: [AuthorRef!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { inputs: Array<{ id: string; name: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({ id: input.id, name: `N-${input.name}` }));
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
          author: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', author: { id: 'a1', name: 'Ada', secret: 'x' } },
            { id: 'b2', author: { id: 'a2', name: 'Bea', secret: 'y' } },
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
          profile: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch.author { id name }"
              keyField: "author.id"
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
          profile {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'profile');
    expect(hop?.kind).toBe('BatchFetch');
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', profile: { id: 'a1', name: 'N-Ada' } },
        { id: 'b2', profile: { id: 'a2', name: 'N-Bea' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([
      { id: 'a1', name: 'Ada' },
      { id: 'a2', name: 'Bea' },
    ]);
  });

  it('infers a join key from a single-field $batch { key } brace', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorFilter {
          authorId: ID!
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
          lookup: (_root, args: { inputs: Array<{ authorId: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({
              id: input.authorId,
              name: input.authorId.toUpperCase(),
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
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch { authorId }"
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
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { id: 'a1', name: 'A1' } },
        { id: 'b2', author: { id: 'a2', name: 'A2' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([{ authorId: 'a1' }, { authorId: 'a2' }]);
  });
});
