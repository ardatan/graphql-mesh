import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../src/backbone/execute/resolveTo/write';
import { buildQueryPlan, getBackboneExecutorBySchema } from '../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../src/stitchSchemas';
import { exec, findResolveToNode, makeTargetSchema } from './helpers';
import { planTree } from '../../../planTree';

describe('resolveTo result-absorb', () => {
  it('keeps concrete resultSelection when absorbing overlapping interface node', async () => {
    // Different resultSelection on interface vs concrete → distinct contract keys →
    // unionAbstractResolveToSelectionsOntoConcrete absorbs selections onto the
    // concrete node and must rebuild with the concrete mapping (dotted wrap +
    // shared-parent subfields).
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!): AuthorPayload!
        }
        type AuthorPayload {
          data: AuthorData!
          displayName: String!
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
          author: (_root, { id }: { id: string }) => ({
            displayName: `DN-${id}`,
            data: { author: { id, name: `N-${id}` } },
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        interface Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node & Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node!]!
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'Book', id: 'b1', authorId: 'a1' },
            { __typename: 'Book', id: 'b2', authorId: 'a2' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Alpha: { __resolveType: (o: { __typename: string }) => o.__typename },
      },
    });
    const attachResolveTo = (typeName: string, resultSelection: string) => {
      const type = schema.getType(typeName) as any;
      const field = type?.getFields?.()?.author;
      if (!field) {
        throw new Error(`missing ${typeName}.author`);
      }
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Authors',
              sourceTypeName: 'Query',
              sourceFieldName: 'author',
              sourceArgs: { id: '{root.authorId}' },
              resultSelection,
            },
          ],
        },
      };
    };
    // Interface mapping differs from concrete so absorb (not same-contract merge) runs.
    attachResolveTo('Alpha', 'name: displayName');
    attachResolveTo('Book', 'data.author');

    // Interface-only `name` vs concrete-only `id` so absorb must keep both
    // exclusive client fields on the concrete node (not only shared ones).
    const document = parse(/* GraphQL */ `
      query {
        items {
          ... on Alpha {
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
    const node = findResolveToNode(planTree(plan), 'author', 'Book');
    expect(node?.kind).toBe('FetchNode');
    if (node?.kind === 'FetchNode') {
      expect(node.parentTypeName).toBe('Book');
      expect(node.resolveToWrite?.resultSelection).toBe('data.author');
      const printed = JSON.stringify(node.rootField?.selectionSet ?? node.selectionSet);
      // Concrete dotted wrap must survive absorb; both exclusive fields remain.
      expect(printed).toMatch(/"value":"data"/);
      expect(printed).toMatch(/"value":"author"/);
      expect(printed).toMatch(/"value":"id"/);
      expect(printed).toMatch(/"value":"name"/);
    }
    const executor = getBackboneExecutorBySchema(schema);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      items: [{ author: { id: 'a1', name: 'N-a1' } }, { author: { id: 'a2', name: 'N-a2' } }],
    });
  });
});
