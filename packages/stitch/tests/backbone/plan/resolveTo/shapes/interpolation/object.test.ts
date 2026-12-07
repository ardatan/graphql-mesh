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

describe('resolveTo interpolation-object', () => {
  it('object-form and string-form sourceArgs produce identical plans and results', async () => {
    const receivedObject: Array<Record<string, any>> = [];
    const receivedString: Array<Record<string, any>> = [];
    const makeAuthors = (received: Array<Record<string, any>>) =>
      makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            author(id: ID!, locale: String): Author
          }
          type Author {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: {
            author: (_root, args) => {
              received.push(args);
              return {
                id: args.id,
                name: `${args.id}@${args.locale}`,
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
          book: () => ({ id: 'b1', authorId: 'a9' }),
        },
      },
    });
    const stitchWith = (sourceArgs: unknown, received: Array<Record<string, any>>) => {
      const authorsSchema = makeAuthors(received);
      return stitchSchemas({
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
                sourceFieldName: "author"
                sourceArgs: ${
                  typeof sourceArgs === 'string'
                    ? `"""${sourceArgs}"""`
                    : `{ id: "{root.authorId}", locale: "{$context.locale}" }`
                }
              )
          }
        `,
      });
    };
    const objectSchema = stitchWith(
      { id: '{root.authorId}', locale: '{$context.locale}' },
      receivedObject,
    );
    const stringSchema = stitchWith(
      '{ id: $this.authorId locale: $context.locale }',
      receivedString,
    );
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const objectPlan = buildStitchPlan(objectSchema, document.definitions[0] as any, {}, undefined);
    const stringPlan = buildStitchPlan(stringSchema, document.definitions[0] as any, {}, undefined);
    expect(objectPlan.incompleteReasons).toEqual([]);
    expect(stringPlan.incompleteReasons).toEqual([]);
    const objectHop = findResolveToHop(objectPlan.root, 'author');
    const stringHop = findResolveToHop(stringPlan.root, 'author');
    expect(objectHop?.kind).toBe('Fetch');
    expect(stringHop?.kind).toBe('Fetch');
    if (objectHop?.kind === 'Fetch' && stringHop?.kind === 'Fetch') {
      expect(objectHop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(stringHop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(
        objectHop.resolveToWrite?.sourceArgsJsonSelection?.replace(/\s+/g, ' ').trim(),
      ).toEqual(stringHop.resolveToWrite?.sourceArgsJsonSelection?.replace(/\s+/g, ' ').trim());
      expect(objectHop.resolveToWrite?.argsFromParent).toEqual(
        stringHop.resolveToWrite?.argsFromParent,
      );
    }
    const objectRes = await exec(getBackboneExecutorBySchema(objectSchema), {
      document,
      context: { locale: 'tr' },
    });
    const stringRes = await exec(getBackboneExecutorBySchema(stringSchema), {
      document,
      context: { locale: 'tr' },
    });
    expect(objectRes.errors).toBeUndefined();
    expect(stringRes.errors).toBeUndefined();
    expect(objectRes.data).toEqual(stringRes.data);
    expect(objectRes.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@tr' } },
    });
    expect(receivedObject).toEqual(receivedString);
    expect(receivedObject).toEqual([{ id: 'a9', locale: 'tr' }]);
  });

  it('keeps object sourceArgs with scalar literals on the classic interpolator path', async () => {
    const schema = makeTargetSchema({
      sourceName: 'Subgraph1',
      sourceTypeName: 'Query',
      sourceFieldName: 'complexData',
      sourceArgs: {
        id: '{root.id}',
        active: true,
        cursor: 'static',
      },
    });
    const document = parse('{ targets { id complexDataItem { key } } }');
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'complexDataItem');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgTemplates).toMatchObject({
        id: '{root.id}',
        active: true,
        cursor: 'static',
      });
    }
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
      id: 't1',
      active: true,
      cursor: 'static',
    });
  });

  it('keeps mixed-text object sourceArgs on the classic path and still infers deps', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(label: String!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, args) => {
            received.push(args);
            return { id: 'a1', name: args.label };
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
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'a9' }),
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
              sourceFieldName: "author"
              sourceArgs: { label: "id={root.authorId}" }
            )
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
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgTemplates).toEqual({
        label: 'id={root.authorId}',
      });
    }
    const res = await exec(getBackboneExecutorBySchema(stitched), { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a1', name: 'id=a9' } },
    });
    expect(received).toEqual([{ label: 'id=a9' }]);
  });

  it('remaps {$this.profile} the same way as {root.profile}', () => {
    const remapped = remapRootPathsInResolveToTemplates(
      {
        id: '{$this.profile.id}',
        tags: ['{$this.profile[0].id}', '{root.other.id}'],
      },
      { profile: '__mesh_rss_profile' },
    );
    expect(remapped).toEqual({
      id: '{$this.__mesh_rss_profile.id}',
      tags: ['{$this.__mesh_rss_profile[0].id}', '{root.other.id}'],
    });
  });

  it('applyResolveToJsonSelection maps result payloads', () => {
    const mapped = applyResolveToJsonSelection(
      '$.items->first',
      { root: {}, args: {}, context: {}, env: {} },
      { items: [{ id: 'p9', displayName: 'name-p9' }] },
    );
    expect(mapped).toMatchObject({ id: 'p9', displayName: 'name-p9' });
  });
});
