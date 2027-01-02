import { graphql, type GraphQLSchema } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';

const byIds = (root: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id }));

const orders = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      order: Order!
      customersByIds(ids: [ID!]!): [Customer!]!
    }
    type Order {
      id: ID!
      alt: ID!
    }
    type Customer {
      id: ID!
      balance: Float
    }
  `,
  resolvers: {
    Query: { order: () => ({ id: 'o1', alt: 'o2' }), customersByIds: byIds },
    Customer: { balance: ({ id }: { id: string }) => (id === 'c1' ? 10 : 99) },
  },
});

const customers = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      ordersByIds(ids: [ID!]!): [Order!]!
    }
    type Order {
      id: ID!
      total: Float
      customer: Customer!
    }
    type Customer {
      id: ID!
      referrerId: ID!
    }
  `,
  resolvers: {
    Query: { ordersByIds: byIds },
    Order: {
      total: ({ id }: { id: string }) => (id === 'o1' ? 5 : 55),
      customer: () => ({ id: 'c1', referrerId: 'c2' }),
    },
  },
});

export type KeyConfig = { selectionSet: string; key: (parent: any) => unknown };

export const plainKey: KeyConfig = { selectionSet: '{ id }', key: ({ id }) => id };
export const aliasedKey: KeyConfig = {
  selectionSet: '{ id mergeKey: id }',
  key: ({ mergeKey }) => mergeKey,
};
export const aliasOnlyKey: KeyConfig = {
  selectionSet: '{ mergeKey: id }',
  key: ({ mergeKey }) => mergeKey,
};

export function stitchWithKey(config: KeyConfig): GraphQLSchema {
  const merge = (fieldName: string) => ({
    ...config,
    fieldName,
    argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
  });
  return stitchSchemas({
    subschemas: [
      { schema: orders, merge: { Customer: merge('customersByIds') } },
      { schema: customers, merge: { Order: merge('ordersByIds') } },
    ],
  });
}

export async function run(config: KeyConfig, source: string) {
  const { data, errors } = await graphql({ schema: stitchWithKey(config), source });
  expect(errors).toBeUndefined();
  return data;
}
