import {
  GraphQLError,
  Kind,
  OperationTypeNode,
  parse,
  print,
  type OperationDefinitionNode,
} from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { RenameRootFields } from '@graphql-tools/wrap';
import { executeResolveToBatchFetch } from '../../../../src/backbone/execute/resolveTo/batch/index';
import {
  buildQueryPlan,
  buildQueryPlanDependencies,
  collectExecutableNodes,
  getBackboneExecutorBySchema,
  mergeLocalFieldNodesForTest,
} from '../../../../src/backbone/index';
import { compileDelegatedDocument } from '../../../../src/backbone/plan/delegate/document';
import type { BackboneExecutionContext, QueryPlanNode } from '../../../../src/backbone/types';
import { stitchSchemas } from '../../../../src/stitchSchemas';
import { planTree } from '../../planTree';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('resolveTo BatchFetch', () => {
  it('fans embedded batch errors to every shared parent gateway path', async () => {
    // Nullable `name` keeps an embedded GraphQLError leaf (not null-bubbled).
    const authorsNullable = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({
              id,
              name: new GraphQLError('bad name', { path: ['authors', 0, 'name'] }),
            })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => {
            // Same parent object at two response positions.
            const shared = { id: '0', authorId: '1' };
            return [shared, shared];
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'authors',
          schema: authorsNullable,
          executor: createDefaultExecutor(authorsNullable),
        },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String
        }
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors?.length).toBeGreaterThanOrEqual(2);
    const paths = (result.errors ?? []).map(e => e.path);
    expect(paths).toContainEqual(['books', 0, 'author', 'name']);
    expect(paths).toContainEqual(['books', 1, 'author', 'name']);
    expect(result.data).toEqual({
      books: [
        { id: '0', author: { id: '1', name: null } },
        { id: '0', author: { id: '1', name: null } },
      ],
    });
  });

  it('preserves both nodes completesIds/dependsOn when coalescing overlapping BatchFetches', () => {
    const subschema = { name: 'authors' } as any;
    const clientField = parse('{ author { id } }').definitions[0] as any;
    const fieldNode = clientField.selectionSet.selections[0];
    const rootField = parse('{ authors { id } }').definitions[0] as any;
    const rf = rootField.selectionSet.selections[0];
    const emptySel = {
      kind: Kind.SELECTION_SET as typeof Kind.SELECTION_SET,
      selections: [] as const,
    };
    const baseBatch = {
      kind: 'BatchFetch' as const,
      subschema,
      aliases: [
        {
          alias: '_e0',
          entityTypeName: 'Book',
          selectionSet: emptySel,
          flattenPaths: [['books']],
        },
      ],
      resolveToBatch: {
        responseKey: 'author',
        keyField: 'authorId',
        keysArg: 'ids',
        valueKeyField: 'id',
        rootField: rf,
        clientFieldNode: fieldNode,
        parentTypeName: 'Book',
        sourceTypeName: 'Query',
      },
    };
    const booksFetch = {
      kind: 'Fetch' as const,
      id: 'booksFetch',
      completesIds: ['booksFetch'],
      subschema,
      selectionSet: emptySel,
    };
    const accountFetch = {
      kind: 'Fetch' as const,
      id: 'accountFetch',
      completesIds: ['accountFetch'],
      subschema,
      selectionSet: emptySel,
    };
    const a = {
      ...baseBatch,
      id: 'f1',
      completesIds: ['f1'],
      dependsOn: ['booksFetch'],
    };
    const b = {
      ...baseBatch,
      id: 'f2',
      completesIds: ['f2'],
      dependsOn: ['accountFetch'],
      continue: {
        kind: 'Fetch' as const,
        id: 'cont',
        completesIds: ['cont'],
        dependsOn: ['f2'],
        subschema,
        selectionSet: emptySel,
      },
    };
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          _empty: String
        }
      `,
    });
    const merged = mergeLocalFieldNodesForTest(schema, a, b);
    expect(merged.kind).toBe('BatchFetch');
    if (merged.kind !== 'BatchFetch') {
      throw new Error('expected BatchFetch');
    }
    expect(new Set(merged.completesIds)).toEqual(new Set(['f1', 'f2']));
    expect(new Set(merged.dependsOn)).toEqual(new Set(['booksFetch', 'accountFetch']));
    // Continuation still waits on f2 — merged node must complete that id.
    expect(merged.continue?.kind).toBe('Fetch');
    expect((merged.continue as any).dependsOn).toContain('f2');
    const nodes: any[] = [];
    collectExecutableNodes(
      { kind: 'Parallel', nodes: [booksFetch, accountFetch, merged] },
      nodes,
      {},
    );
    // Dependencies must accept continuation dependsOn against preserved completesIds.
    expect(() => buildQueryPlanDependencies(nodes)).not.toThrow();
  });

  it('refuses BatchFetch coalesce that would create a transitive dependsOn cycle', () => {
    // A waits on X; X waits on B. Merging A+B would cycle even though neither
    // directly dependsOn the other (and dependencies-meta strip would hide a direct wait).
    const subschema = { name: 'authors' } as any;
    const clientField = parse('{ author { id } }').definitions[0] as any;
    const fieldNode = clientField.selectionSet.selections[0];
    const rootField = parse('{ authors { id } }').definitions[0] as any;
    const rf = rootField.selectionSet.selections[0];
    const emptySel = {
      kind: Kind.SELECTION_SET as typeof Kind.SELECTION_SET,
      selections: [] as const,
    };
    const baseBatch = {
      kind: 'BatchFetch' as const,
      subschema,
      aliases: [
        {
          alias: '_e0',
          entityTypeName: 'Book',
          selectionSet: emptySel,
          flattenPaths: [['books']],
        },
      ],
      resolveToBatch: {
        responseKey: 'author',
        keyField: 'authorId',
        keysArg: 'ids',
        valueKeyField: 'id',
        rootField: rf,
        clientFieldNode: fieldNode,
        parentTypeName: 'Book',
        sourceTypeName: 'Query',
      },
    };
    const x = {
      kind: 'Fetch' as const,
      id: 'x',
      completesIds: ['x'],
      dependsOn: ['f2'],
      subschema,
      selectionSet: emptySel,
    };
    const a = {
      ...baseBatch,
      id: 'f1',
      completesIds: ['f1'],
      dependsOn: ['x'],
    };
    const b = {
      ...baseBatch,
      id: 'f2',
      completesIds: ['f2'],
      dependsOn: ['booksFetch'],
    };
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          _empty: String
        }
      `,
    });
    const merged = mergeLocalFieldNodesForTest(schema, a, b, [x, a, b]);
    // Refuse merge — keep the first node unchanged.
    expect(merged).toBe(a);
    expect(a.completesIds).toEqual(['f1']);
  });

  it('keeps Author wrapper when rebuilding overlapping batch selections over abstract result', async () => {
    // people → [Node]; gateway Book.author → Author. Overlapping fragment merge
    // rebuilds via resolveToBatchSourceSelection and must pass gateway schema
    // so `name` stays under `... on Author` (not bare items { name }).
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type Author implements Node {
          id: ID!
          name: String!
        }
        type AuthorConnection {
          items: [Node]
        }
        type Query {
          people(ids: [ID!]!): AuthorConnection
        }
      `,
      resolvers: {
        Query: {
          people: (_: unknown, { ids }: { ids: string[] }) => ({
            items: ids.map(id => ({ __typename: 'Author', id, name: `A${id}` })),
          }),
        },
        Node: { __resolveType: () => 'Author' },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'people',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            result: 'items',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          ... on Book {
            author {
              name
            }
          }
          ... on Book {
            author {
              id
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const batches: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') batches.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    expect(batches).toHaveLength(1);
    const printed = print(batches[0].resolveToBatch.rootField.selectionSet).replace(/\s+/g, ' ');
    expect(printed).toMatch(/\.\.\.\s*on\s+Author/);
    expect(printed).toMatch(/name/);
    expect(printed).not.toMatch(/items\s*\{\s*name\s*\}/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { name: 'A1', id: '1' } }],
    });
  });

  it('keeps nested profile after fan-out when resultPath is also profile', async () => {
    // Put the *same* parent object directly in the BatchFetch execution context
    // (not only via createDefaultExecutor) so shared identity is guaranteed.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          name: String
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Wrapper {
          profile: Author
        }
        type Query {
          wrapped(ids: [ID]): [Wrapper]
        }
      `,
      resolvers: {
        Query: {
          wrapped: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({
              profile: {
                id,
                profile: {
                  name: new GraphQLError('bad name', {
                    path: ['wrapped', 0, 'profile', 'profile', 'name'],
                  }),
                },
              },
            })),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        type Profile {
          name: String
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Book {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [],
        },
        Book: {
          author: () => null,
        },
      },
    });
    const clientField = parse('{ author { profile { name } } }').definitions[0] as any;
    const fieldNode = clientField.selectionSet.selections[0];
    const rootField = parse('{ wrapped { profile { id profile { name } } } }')
      .definitions[0] as any;
    const rf = rootField.selectionSet.selections[0];
    const authorsSub = [...(schema.extensions as any).stitchingInfo.subschemaMap.values()].find(
      (s: any) => s.name === 'authors',
    );
    expect(authorsSub).toBeTruthy();
    const shared = { id: '0', authorId: '1' };
    const data = { books: [shared, shared] };
    expect(data.books[0]).toBe(data.books[1]);
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            profile {
              name
            }
          }
        }
      }
    `);
    const operation = document.definitions[0] as OperationDefinitionNode;
    const batchNode: Extract<QueryPlanNode, { kind: 'BatchFetch' }> = {
      kind: 'BatchFetch',
      subschema: authorsSub,
      delegatedDocument: compileDelegatedDocument(
        {
          schema,
          fragments: {},
          operation,
          context: {},
        } as any,
        authorsSub,
        OperationTypeNode.QUERY,
        rf.name.value,
        rf.selectionSet,
        rf,
      ),
      aliases: [
        {
          alias: '_e0',
          entityTypeName: 'Book',
          selectionSet: { kind: Kind.SELECTION_SET, selections: [] },
          flattenPaths: [['books']],
        },
      ],
      resolveToBatch: {
        responseKey: 'author',
        keyField: 'authorId',
        keysArg: 'ids',
        valueKeyField: 'id',
        resultPath: 'profile',
        rootField: rf,
        clientFieldNode: fieldNode,
        parentTypeName: 'Book',
        sourceTypeName: 'Query',
        operation: OperationTypeNode.QUERY,
      },
    };
    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation,
      fragments: {},
      variableValues: {},
      contextValue: {},
      rootValue: {},
      data,
      errors: [],
    };
    await executeResolveToBatchFetch(batchNode, ctx);
    const paths = ctx.errors.map(e => (e as GraphQLError).path);
    expect(paths).toContainEqual(['books', 0, 'author', 'profile', 'name']);
    expect(paths).toContainEqual(['books', 1, 'author', 'profile', 'name']);
    expect(paths.some(p => p?.join('.') === 'books.0.author.name')).toBe(false);
    expect(data.books[0]).toBe(data.books[1]);
  });

  it('rebuilds overlapping renamed batch selections with concrete Author fragment', async () => {
    // Transport `people` renamed to public `authorsByIds`. Overlapping Book
    // fragments force coalesce rebuild; sourceSchema must be transformed so
    // abstract items stay under `... on Author`.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type Author implements Node {
          id: ID!
          name: String!
        }
        type AuthorConnection {
          items: [Node]
        }
        type Query {
          people(ids: [ID!]!): AuthorConnection
        }
      `,
      resolvers: {
        Query: {
          people: (_: unknown, { ids }: { ids: string[] }) => ({
            items: ids.map(id => ({ __typename: 'Author', id, name: `A${id}` })),
          }),
        },
        Node: { __resolveType: () => 'Author' },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'authors',
          schema: authors,
          executor: createDefaultExecutor(authors),
          transforms: [
            new RenameRootFields((_op, name) => (name === 'people' ? 'authorsByIds' : name)),
          ],
        },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authorsByIds',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            result: 'items',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          ... on Book {
            author {
              name
            }
          }
          ... on Book {
            author {
              id
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const batches: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') batches.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    expect(batches).toHaveLength(1);
    expect(batches[0].resolveToBatch.rootField.name.value).toBe('authorsByIds');
    const printed = print(batches[0].resolveToBatch.rootField.selectionSet).replace(/\s+/g, ' ');
    expect(printed).toMatch(/\.\.\.\s*on\s+Author/);
    expect(printed).toMatch(/name/);
    expect(printed).not.toMatch(/items\s*\{\s*name\s*\}/);

    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { name: 'A1', id: '1' } }],
    });
  });
});

describe('resolveTo BatchFetch with a failing non-null field', () => {
  const fail = () => {
    throw new Error('strict failed');
  };
  const authors = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Author {
        id: ID!
        name: String
        strict: String!
        friend: Author
      }
      type Query {
        authors(ids: [ID!]!): [Author]!
      }
    `,
    resolvers: {
      Query: {
        authors: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => ({ __typename: 'Author', id, name: `A${id}` })),
      },
      Author: { strict: fail, friend: () => ({ __typename: 'Author', id: '1', name: 'A1' }) },
    },
  });
  const books = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Book {
        id: ID!
        authorId: ID!
      }
      type Query {
        books: [Book]
      }
    `,
    resolvers: { Query: { books: () => [{ id: '0', authorId: '1' }] } },
  });
  const scores = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Author {
        id: ID!
        score: Int
        rank: Int!
      }
      type Query {
        scoresByIds(ids: [ID!]!): [Author]!
      }
    `,
    resolvers: {
      Query: {
        scoresByIds: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => ({ __typename: 'Author', id, score: 10 })),
      },
      Author: { rank: fail },
    },
  });
  const scoreRequests: string[] = [];
  const scoresExecutor = createDefaultExecutor(scores);
  const schema = stitchSchemas({
    subschemas: [
      {
        name: 'authors',
        schema: authors,
        executor: createDefaultExecutor(authors),
        merge: { Author: { selectionSet: '{ id }' } },
      },
      { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      {
        name: 'scores',
        schema: scores,
        executor: request => {
          scoreRequests.push(print(request.document));
          return scoresExecutor(request);
        },
        merge: {
          Author: {
            selectionSet: '{ id }',
            fieldName: 'scoresByIds',
            key: ({ id }: { id: string }) => id,
            argsFromKeys: (ids: readonly string[]) => ({ ids }),
          },
        },
      },
    ],
    typeDefs: /* GraphQL */ `
      extend type Book {
        author: Author
      }
    `,
    resolvers: { Book: { author: () => null } },
  });
  const field = (schema.getType('Book') as any).getFields().author;
  field.extensions = {
    ...field.extensions,
    directives: {
      resolveTo: [
        {
          sourceName: 'authors',
          sourceTypeName: 'Query',
          sourceFieldName: 'authors',
          keyField: 'authorId',
          keysArg: 'ids',
          valueKeyField: 'id',
        },
      ],
    },
  };

  function planNodes(document: ReturnType<typeof parse>) {
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    return nodesOf(planTree(plan));
  }

  function nodesOf(root: any) {
    const nodes: any[] = [];
    const walk = (node: any) => {
      if (!node) return;
      nodes.push(node);
      walk(node.continue);
      node.nodes?.forEach(walk);
    };
    walk(root);
    return nodes;
  }

  it('keeps the data of another resolveTo batch', async () => {
    const document = parse('{ books { author { name } other: author { strict } } }');
    expect(planNodes(document).filter(node => node.resolveToBatch)).toHaveLength(2);
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.data).toEqual({ books: [{ author: { name: 'A1' }, other: null }] });
  });

  it('splits merged entity fetches in the continuation of a resolveTo batch', async () => {
    const document = parse('{ books { author { friend { score } other: friend { rank } } } }');
    const [batch] = planNodes(document).filter(node => node.resolveToBatch);
    expect(nodesOf(batch.continue).filter(node => node.entityLists)).toHaveLength(1);
    scoreRequests.length = 0;
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.data).toEqual({
      books: [{ author: { friend: { score: 10 }, other: null } }],
    });
    expect(result.errors?.map(error => error.path)).toEqual([
      ['books', 0, 'author', 'other', 'rank'],
    ]);
    expect(scoreRequests).toHaveLength(1);
  });
});
