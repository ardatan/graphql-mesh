import { parse, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { buildStitchPlan, getBackboneExecutorBySchema } from '../../../../src/backbone/index';
import { stitchSchemas } from '../../../../src/stitchSchemas';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('resolveTo abstract absorb preserves resultType', () => {
  it('keeps Author fragment when absorbing Node.author onto Book.author Fetch', () => {
    // Concrete Book.author Fetch absorbs abstract Node.author sibling. Without
    // resolveToSourceSelection, wrapSelectionUnderResultPath alone drops
    // resultType and selects Author-only fields bare under the union wrapper.
    const people = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        union Person = Author
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          person(id: ID!): Person
        }
      `,
      resolvers: {
        Query: {
          person: (_: unknown, { id }: { id: string }) => ({
            __typename: 'Author',
            id,
            name: `A${id}`,
          }),
        },
        Person: { __resolveType: () => 'Author' },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
        }
        type Query {
          node: Node
        }
      `,
      resolvers: {
        Query: {
          node: () => ({ __typename: 'Book', id: '0', authorId: '1' }),
        },
        Node: { __resolveType: () => 'Book' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'people', schema: people, executor: createDefaultExecutor(people) },
        { name: 'catalog', schema: catalog, executor: createDefaultExecutor(catalog) },
      ],
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        extend interface Node {
          author: Author
        }
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Node: {
          author: () => null,
        },
        Book: {
          author: () => null,
        },
      },
    });
    const resolveTo = [
      {
        sourceName: 'people',
        sourceTypeName: 'Query',
        sourceFieldName: 'person',
        sourceArgs: { id: '{root.authorId}' },
        resultType: 'Author',
      },
    ];
    for (const typeName of ['Node', 'Book']) {
      const field = (schema.getType(typeName) as any).getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: { resolveTo },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        node {
          ... on Book {
            author {
              name
            }
          }
          ... on Node {
            author {
              id
            }
          }
        }
      }
    `);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const writes: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'author') writes.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(plan.root);
    expect(writes.length).toBeGreaterThanOrEqual(1);
    const bookWrite = writes.find((w: any) => w.parentTypeName === 'Book') ?? writes[0];
    const printed = print(bookWrite.rootField.selectionSet).replace(/\s+/g, ' ');
    expect(printed).toMatch(/\.\.\.\s*on\s+Author/);
    expect(printed).toMatch(/name/);
  });
});

describe('resolveTo interface field inheritance', () => {
  it('inherits interface @resolveTo onto concrete local fields without the directive', async () => {
    // Mesh v1 synthesized additionalResolvers + inheritResolversFromInterfaces.
    // v2 plans first-class hops from field directives; User.self must still
    // pick up Node.self's @resolveTo when the concrete field omits it.
    const test = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type User implements Node {
          id: ID!
          name: String!
        }
        type Query {
          node(id: ID!): Node
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          node: (_: unknown, { id }: { id: string }) =>
            id === '1' ? { __typename: 'User', id: '1', name: 'Alice' } : null,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'Test', schema: test, executor: createDefaultExecutor(test) }],
      typeDefs: /* GraphQL */ `
        extend interface Node {
          self: Node!
        }
        extend type User {
          self: Node!
        }
      `,
    });
    const resolveTo = [
      {
        sourceName: 'Test',
        sourceTypeName: 'Query',
        sourceFieldName: 'node',
        sourceArgs: { id: '{root.id}' },
        requiredSelectionSet: '{ id }',
      },
    ];
    const nodeSelf = (schema.getType('Node') as any).getFields().self;
    nodeSelf.extensions = {
      ...nodeSelf.extensions,
      directives: { resolveTo },
    };
    // User.self intentionally has no @resolveTo (gateway e2e pattern).

    const document = parse(/* GraphQL */ `
      query {
        node(id: "1") {
          id
          ... on User {
            name
          }
          self {
            id
            ... on User {
              name
            }
          }
        }
      }
    `);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const writes: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'self') writes.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(plan.root);
    expect(writes.length).toBeGreaterThanOrEqual(1);
    expect(
      writes.some(
        (w: any) =>
          w.parentTypeName === 'User' ||
          w.parentTypeName === 'Node' ||
          w.resolveToWrite?.sourceName === 'Test',
      ),
    ).toBe(true);

    const result = await exec(getBackboneExecutorBySchema(schema), {
      document,
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      node: {
        id: '1',
        name: 'Alice',
        self: { id: '1', name: 'Alice' },
      },
    });
  });

  it('plans User.self as resolveToWrite when only Node.self has @resolveTo', () => {
    const test = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type User implements Node {
          id: ID!
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_: unknown, { id }: { id: string }) => ({ __typename: 'User', id }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'Test', schema: test, executor: createDefaultExecutor(test) }],
      typeDefs: /* GraphQL */ `
        extend interface Node {
          self: Node!
        }
        extend type User {
          self: Node!
        }
      `,
    });
    (schema.getType('Node') as any).getFields().self.extensions = {
      directives: {
        resolveTo: [
          {
            sourceName: 'Test',
            sourceTypeName: 'Query',
            sourceFieldName: 'user',
            sourceArgs: { id: '{root.id}' },
            requiredSelectionSet: '{ id }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        user(id: "1") {
          self {
            id
          }
        }
      }
    `);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const writes: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'self') writes.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(plan.root);
    // Query.user returns concrete User; planning User.self must inherit Node.self.
    expect(writes.some((w: any) => w.parentTypeName === 'User')).toBe(true);
  });
});
