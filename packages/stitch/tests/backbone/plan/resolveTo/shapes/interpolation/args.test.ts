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

describe('resolveTo interpolation-args', () => {
  it('plans and executes @resolveTo sourceArgs using {$args.*} and {$env.*}', async () => {
    const prevRegion = process.env.MESH_TEST_RESOLVETO_REGION;
    process.env.MESH_TEST_RESOLVETO_REGION = 'eu-west';
    try {
      const receivedArgs: Array<Record<string, any>> = [];
      const itemsSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            item(id: ID!, region: String): Item
          }
          type Item {
            id: ID!
            label: String!
          }
        `,
        resolvers: {
          Query: {
            item: (_root, args) => {
              receivedArgs.push(args);
              return { id: args.id, label: `${args.id}@${args.region}` };
            },
          },
        },
      });
      const stitched = stitchSchemas({
        subschemas: [
          {
            name: 'Items',
            schema: itemsSchema,
            executor: createDefaultExecutor(itemsSchema),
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
          extend type Query {
            lookupItem(itemId: ID!): Item
              @resolveTo(
                sourceName: "Items"
                sourceTypeName: "Query"
                sourceFieldName: "item"
                sourceArgs: { id: "{$args.itemId}", region: "{$env.MESH_TEST_RESOLVETO_REGION}" }
              )
          }
        `,
      });
      const document = parse(/* GraphQL */ `
        query {
          lookupItem(itemId: "42") {
            id
            label
          }
        }
      `);
      const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
      const hop = findResolveToHop(plan.root, 'lookupItem');
      expect(hop?.kind).toBe('Fetch');
      if (hop?.kind === 'Fetch') {
        // Classic object form compiles to JSONSelection at plan time.
        expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
        expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/\$args\.itemId/);
        expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(
          /\$env\.MESH_TEST_RESOLVETO_REGION/,
        );
      }
      const executor = getBackboneExecutorBySchema(stitched);
      const res = await exec(executor, { document });
      expect(res.errors).toBeUndefined();
      expect(res.data).toEqual({ lookupItem: { id: '42', label: '42@eu-west' } });
      expect(receivedArgs).toEqual([{ id: '42', region: 'eu-west' }]);
    } finally {
      if (prevRegion === undefined) {
        delete process.env.MESH_TEST_RESOLVETO_REGION;
      } else {
        process.env.MESH_TEST_RESOLVETO_REGION = prevRegion;
      }
    }
  });

  it('plans and executes @resolveTo sourceArgs using {$request.headers.*}', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!, tenant: String): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, args) => {
            receivedArgs.push(args);
            return { id: args.id, name: `${args.id}@${args.tenant}` };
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
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", tenant: "{$request.headers.x-tenant->first}" }
            )
        }
      `,
    });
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
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons ?? []).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    const executor = getBackboneExecutorBySchema(stitched);
    const headers = new Headers({ 'x-tenant': 'acme' });
    const res = await exec(executor, {
      document,
      context: { request: { headers } },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@acme' } },
    });
    expect(receivedArgs).toEqual([{ id: 'a9', tenant: 'acme' }]);
  });

  it('plans and executes @resolveTo sourceArgs using {$this.*} and {$context.*}', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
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
            receivedArgs.push(args);
            return { id: args.id, name: `${args.id}@${args.locale}` };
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
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", locale: "{$context.locale}" }
            )
        }
      `,
    });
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
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/\$this\.authorId/);
      expect(hop.resolveToWrite?.argsFromParent).toEqual({ id: 'authorId' });
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, {
      document,
      context: { locale: 'tr' },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@tr' } },
    });
    expect(receivedArgs).toEqual([{ id: 'a9', locale: 'tr' }]);
  });
});
