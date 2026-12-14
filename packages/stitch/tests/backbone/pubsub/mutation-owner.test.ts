import { parse, print } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { buildQueryPlan } from '../../../src/backbone/index.js';
import { stitchSchemas } from '../../../src/stitchSchemas.js';
import { planTree } from '../planTree';

describe('pubsub-adjacent mutation owner ranking', () => {
  it('keeps client-selected __typename from triggering abstract id fallback', () => {
    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          _empty: String
        }
        interface Node {
          id: ID!
        }
        type Product implements Node {
          id: ID!
        }
        type Mutation {
          update: Node
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'Product' },
        Mutation: {
          update: () => ({ __typename: 'Product', id: 'a' }),
        },
      },
    });
    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          _empty: String
        }
        interface Node {
          id: ID!
        }
        type Product implements Node {
          id: ID!
          name: String
        }
        type Mutation {
          update: Node
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'Product' },
        Mutation: {
          update: () => ({ __typename: 'Product', id: 'b', name: 'from-b' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'A', schema: schemaA },
        { name: 'B', schema: schemaB },
      ],
    });
    const document = parse(/* GraphQL */ `
      mutation {
        update {
          __typename
          ... on Product {
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findFetch = (n: any): any => {
      if (!n) return undefined;
      if (n.kind === 'FetchNode' && n.rootField?.name?.value === 'update') {
        return n;
      }
      if (n.continue) {
        const nested = findFetch(n.continue);
        if (nested) return nested;
      }
      if (n.nodes) {
        for (const child of n.nodes) {
          const nested = findFetch(child);
          if (nested) return nested;
        }
      }
      return undefined;
    };
    const fetch = findFetch(planTree(plan));
    expect(fetch).toBeDefined();
    // Owner A can only keep __typename for this selection; injecting `id` would
    // wrongly make A tie B. B must remain the mutation owner.
    expect(fetch.subschema.name).toBe('B');
    const printed = print(fetch.rootField.selectionSet);
    expect(printed).toContain('name');
  });
});
