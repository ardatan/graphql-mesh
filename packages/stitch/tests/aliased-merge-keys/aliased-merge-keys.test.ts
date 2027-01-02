import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { entryPointAppliesToParent } from '../../src/backbone/mergeEntry.js';
import { entryPointAppliesToParent as classicEntryPointAppliesToParent } from '../../src/entryPointAppliesToParent.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import { aliasedKey, aliasOnlyKey, plainKey, run } from './fixture.js';

describe('aliased merge keys', () => {
  it('keeps an aliased key next to the same field without an alias', async () => {
    expect(await run(aliasedKey, '{ order { customer { id balance } } }')).toEqual({
      order: { customer: { id: 'c1', balance: 10 } },
    });
  });

  it('keeps an aliased key inside an inline fragment', async () => {
    expect(
      await run(aliasedKey, '{ order { customer { ... on Customer { id balance } } } }'),
    ).toEqual({ order: { customer: { id: 'c1', balance: 10 } } });
  });

  it('finds a key that is only selected under an alias', async () => {
    expect(await run(aliasOnlyKey, '{ order { total } }')).toEqual({ order: { total: 5 } });
    expect(await run(aliasOnlyKey, '{ order { customer { balance } } }')).toEqual({
      order: { customer: { balance: 10 } },
    });
  });

  it('does not read a client alias named like the key', async () => {
    expect(await run(plainKey, '{ order { customer { id: referrerId balance } } }')).toEqual({
      order: { customer: { id: 'c2', balance: 10 } },
    });
    expect(
      await run(plainKey, '{ order { customer { ... on Customer { id: referrerId balance } } } }'),
    ).toEqual({ order: { customer: { id: 'c2', balance: 10 } } });
  });

  it('keeps a client alias named like the key on the root object', async () => {
    expect(await run(plainKey, '{ order { id: alt total } }')).toEqual({
      order: { id: 'o2', total: 5 },
    });
    expect(await run(aliasOnlyKey, '{ order { mergeKey: alt total } }')).toEqual({
      order: { mergeKey: 'o2', total: 5 },
    });
  });

  it('keeps a client alias named like an aliased key on a nested object', async () => {
    expect(
      await run(aliasedKey, '{ order { customer { mergeKey: referrerId balance } } }'),
    ).toEqual({ order: { customer: { mergeKey: 'c2', balance: 10 } } });
  });

  it('keeps a client field named like the alias of a key', async () => {
    const config = { selectionSet: '{ referrerId: id }', key: ({ referrerId }: any) => referrerId };
    expect(await run(config, '{ order { customer { referrerId balance } } }')).toEqual({
      order: { customer: { referrerId: 'c2', balance: 10 } },
    });
    expect(await run(config, '{ order { customer { balance referrerId } } }')).toEqual({
      order: { customer: { balance: 10, referrerId: 'c2' } },
    });
  });

  it('reuses a client field that matches the aliased key', async () => {
    expect(
      await run(aliasOnlyKey, '{ order { mergeKey: id customer { mergeKey: id balance } } }'),
    ).toEqual({ order: { mergeKey: 'o1', customer: { mergeKey: 'c1', balance: 10 } } });
  });

  it('checks entry points by the response name of the key', () => {
    const entry = { selectionSet: '{ mergeKey: id }' };
    expect(entryPointAppliesToParent(entry, { mergeKey: 'o1' })).toBe(true);
    expect(entryPointAppliesToParent(entry, { id: 'o1' })).toBe(false);
    expect(classicEntryPointAppliesToParent(entry, { mergeKey: 'o1' })).toBe(true);
    expect(classicEntryPointAppliesToParent(entry, { id: 'o1' })).toBe(false);
  });

  it('keeps two keys that share a response name on different fields', async () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          product: Product
        }
        type Product {
          id: ID!
          sku: ID!
        }
      `,
      resolvers: { Query: { product: () => ({ id: 'id1', sku: 'sku1' }) } },
    });
    const byId = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          byIdValue: String
        }
      `,
      resolvers: {
        Query: { products: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })) },
        Product: { byIdValue: (product: { id: string }) => product.id },
      },
    });
    const bySku = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          productsBySku(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          bySkuValue: String
        }
      `,
      resolvers: {
        Query: {
          productsBySku: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })),
        },
        Product: { bySkuValue: (product: { id: string }) => product.id },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: catalog },
        {
          schema: byId,
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'products',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
            },
          },
        },
        {
          schema: bySku,
          merge: {
            Product: {
              selectionSet: '{ id: sku }',
              fieldName: 'productsBySku',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
            },
          },
        },
      ],
    });
    const onlyId = await graphql({ schema, source: '{ product { byIdValue } }' });
    const onlySku = await graphql({ schema, source: '{ product { bySkuValue } }' });
    const both = await graphql({ schema, source: '{ product { byIdValue bySkuValue } }' });
    expect(onlyId.errors).toBeUndefined();
    expect(onlySku.errors).toBeUndefined();
    expect(both.errors).toBeUndefined();
    expect(onlyId.data).toEqual({ product: { byIdValue: 'id1' } });
    expect(onlySku.data).toEqual({ product: { bySkuValue: 'sku1' } });
    expect(both.data).toEqual({ product: { byIdValue: 'id1', bySkuValue: 'sku1' } });
  });

  it('keeps an entry-point key from overwriting another response name', async () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          product: Product
        }
        type Product {
          id: ID!
          sku: ID!
        }
      `,
      resolvers: { Query: { product: () => ({ id: 'id1', sku: 'sku1' }) } },
    });
    const byId = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          byIdValue: String
        }
      `,
      resolvers: {
        Query: { products: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })) },
        Product: { byIdValue: (product: { id: string }) => product.id },
      },
    });
    const bySku = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          productsBySku(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          sku: ID!
          bySkuValue: String
        }
      `,
      resolvers: {
        Query: {
          productsBySku: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })),
        },
        Product: { bySkuValue: (product: { id: string }) => product.id },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: catalog },
        {
          schema: byId,
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'products',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
            },
          },
        },
        {
          schema: bySku,
          merge: {
            Product: {
              entryPoints: [
                {
                  selectionSet: '{ id: sku }',
                  fieldName: 'productsBySku',
                  key: ({ id }: { id: string }) => id,
                  argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
                },
                {
                  selectionSet: '{ sku }',
                  fieldName: 'productsBySku',
                  key: ({ sku }: { sku: string }) => sku,
                  argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
                },
              ],
            },
          },
        },
      ],
    });
    const onlyId = await graphql({ schema, source: '{ product { byIdValue } }' });
    const onlySku = await graphql({ schema, source: '{ product { bySkuValue } }' });
    const both = await graphql({ schema, source: '{ product { byIdValue bySkuValue } }' });
    expect(onlyId.errors).toBeUndefined();
    expect(onlySku.errors).toBeUndefined();
    expect(both.errors).toBeUndefined();
    expect(onlyId.data).toEqual({ product: { byIdValue: 'id1' } });
    expect(onlySku.data).toEqual({ product: { bySkuValue: 'sku1' } });
    expect(both.data).toEqual({ product: { byIdValue: 'id1', bySkuValue: 'sku1' } });
  });
});
