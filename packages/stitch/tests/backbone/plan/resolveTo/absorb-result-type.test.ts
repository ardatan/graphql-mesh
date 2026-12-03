import { parse, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { buildStitchPlan } from '../../../../src/backbone/index';
import { stitchSchemas } from '../../../../src/stitchSchemas';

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
