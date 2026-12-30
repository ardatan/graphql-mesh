import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { assertSome } from '@graphql-tools/utils';
import {
  createSharedCacheKeyFn,
  getRepresentationIdentity,
} from '../src/backbone/representationIdentity.js';
import { stitchSchemas } from '../src/stitchSchemas.js';

describe('merge on multiple keys', () => {
  const vendorKeysSeen: Array<Array<{ id?: string; upc?: string }>> = [];

  const catalogSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        upc: ID!
        name: String
      }
      type Query {
        productsByUpc(upcs: [ID!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsByUpc: (_root, { upcs }: { upcs: string[] }) =>
          upcs.map(upc => (upc === '1' ? { upc: '1', name: 'Table' } : null)).filter(Boolean),
      },
    },
  });

  const vendorSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        id: ID!
        upc: ID!
        price: Int
      }
      input ProductKey {
        id: ID
        upc: ID
      }
      type Query {
        productsByKey(keys: [ProductKey!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsByKey: (_root, { keys }: { keys: Array<{ id?: string; upc?: string }> }) => {
          vendorKeysSeen.push(keys);
          return keys.map(key => {
            if (key.upc === '1' || key.id === '101') {
              return { id: '101', upc: '1', price: 879 };
            }
            return null;
          });
        },
      },
    },
  });

  const reviewsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        id: ID!
        reviews: [String]
      }
      type Query {
        productsById(ids: [ID!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsById: (_root, { ids }: { ids: string[] }) =>
          ids.map(id => (id === '101' ? { id: '101', reviews: ['works!'] } : null)),
      },
    },
  });

  const gatewaySchema = stitchSchemas({
    subschemas: [
      {
        schema: catalogSchema,
        merge: {
          Product: {
            selectionSet: '{ upc }',
            fieldName: 'productsByUpc',
            key: ({ upc }) => upc,
            argsFromKeys: upcs => ({ upcs }),
          },
        },
      },
      {
        schema: vendorSchema,
        merge: {
          Product: {
            entryPoints: [
              {
                selectionSet: '{ upc }',
                fieldName: 'productsByKey',
                key: ({ upc }) => ({ upc }),
                argsFromKeys: keys => ({ keys }),
              },
              {
                selectionSet: '{ id }',
                fieldName: 'productsByKey',
                key: ({ id }) => ({ id }),
                argsFromKeys: keys => ({ keys }),
              },
            ],
          },
        },
      },
      {
        schema: reviewsSchema,
        merge: {
          Product: {
            selectionSet: '{ id }',
            fieldName: 'productsById',
            key: ({ id }) => id,
            argsFromKeys: ids => ({ ids }),
          },
        },
      },
    ],
  });

  const result = [
    {
      id: '101',
      upc: '1',
      name: 'Table',
      price: 879,
      reviews: ['works!'],
    },
  ];

  beforeEach(() => {
    vendorKeysSeen.length = 0;
  });

  test('works from middle join outward', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsByKey(keys: [{ id: "101" }]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsByKey']).toEqual(result);
  });

  test('works from upc -> join -> id', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsByUpc(upcs: ["1"]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsByUpc']).toEqual(result);
    // Catalog route joins vendor by UPC key.
    expect(vendorKeysSeen.some(keys => keys.some(k => k.upc === '1'))).toBe(true);
  });

  test('works from id -> join -> upc', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsById(ids: ["101"]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsById']).toEqual(result);
    // Reviews route joins vendor by ID key.
    expect(vendorKeysSeen.some(keys => keys.some(k => k.id === '101'))).toBe(true);
  });
});

describe('entry points with different cache key functions', () => {
  it.each([
    { fields: 'one field', upcField: 'byKeys' },
    { fields: 'two fields', upcField: 'byUpc' },
  ])('keeps keys without own fields apart when fetched from $fields', async ({ upcField }) => {
    const resolveKeys = (
      _root: unknown,
      { keys }: { keys: Array<{ id?: string; upc?: string }> },
    ) => keys.map(({ id, upc }) => ({ id, upc, name: id ? `id ${id}` : `upc ${upc}` }));
    const lists = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID
          upc: ID
        }
        type Query {
          products: [Product!]!
        }
      `,
      resolvers: {
        Query: {
          products: () => [{ id: '1' }, { id: '2' }, { upc: '1' }, { upc: '2' }, { id: '2' }],
        },
      },
    });
    const names = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input ProductKey {
          id: ID
          upc: ID
        }
        type Product {
          id: ID
          upc: ID
          name: String
        }
        type Query {
          byKeys(keys: [ProductKey!]!): [Product]!
          byUpc(keys: [ProductKey!]!): [Product]!
        }
      `,
      resolvers: { Query: { byKeys: resolveKeys, byUpc: resolveKeys } },
    });
    const entryPoint = (field: 'id' | 'upc', fieldName: string) => ({
      selectionSet: `{ ${field} }`,
      fieldName,
      key: (parent: Record<string, any>) =>
        parent[field] == null ? undefined : new Map([[field, parent[field]]]),
      argsFromKeys: (keys: readonly any[]) => ({ keys: keys.map(key => Object.fromEntries(key)) }),
      dataLoaderOptions: { cacheKeyFn: (key: Map<string, any>) => key.get(field) },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: lists,
          merge: {
            Product: { entryPoints: [{ selectionSet: '{ id }' }, { selectionSet: '{ upc }' }] },
          },
        },
        {
          schema: names,
          merge: {
            Product: { entryPoints: [entryPoint('id', 'byKeys'), entryPoint('upc', upcField)] },
          },
        },
      ],
    });
    const result = await graphql({ schema, source: '{ products { name } }' });
    expect(result).toEqual({
      data: {
        products: [
          { name: 'id 1' },
          { name: 'id 2' },
          { name: 'upc 1' },
          { name: 'upc 2' },
          { name: 'id 2' },
        ],
      },
    });
  });

  it('keeps symbol cache keys apart when two symbols share a description', async () => {
    const first = Symbol('entity');
    const second = Symbol('entity');
    const ids = new Map<symbol, string>([
      [first, '1'],
      [second, '2'],
    ]);
    const resolveKeys = (_root: unknown, { keys }: { keys: Array<{ id?: string }> }) =>
      keys.map(({ id }) => ({ name: `id ${id}` }));
    const lists = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID
          upc: ID
        }
        type Query {
          products: [Product!]!
        }
      `,
      resolvers: { Query: { products: () => [{ id: '1' }, { id: '2' }] } },
    });
    const names = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input ProductKey {
          id: ID
          upc: ID
        }
        type Product {
          id: ID
          upc: ID
          name: String
        }
        type Query {
          byKeys(keys: [ProductKey!]!): [Product]!
          byUpc(keys: [ProductKey!]!): [Product]!
        }
      `,
      resolvers: { Query: { byKeys: resolveKeys, byUpc: resolveKeys } },
    });
    const entryPoint = (field: 'id' | 'upc', fieldName: string) => ({
      selectionSet: `{ ${field} }`,
      fieldName,
      key: (parent: Record<string, any>) => {
        if (field === 'id') {
          return parent.id === '1'
            ? new Map([['id', first]])
            : parent.id === '2'
              ? new Map([['id', second]])
              : undefined;
        }
        return parent.upc == null ? undefined : new Map([['upc', parent.upc]]);
      },
      argsFromKeys: (keys: readonly any[]) => ({
        keys: keys.map(key => ({ id: ids.get(key.get('id')) ?? key.get('upc') })),
      }),
      dataLoaderOptions: {
        cacheKeyFn: (key: Map<string, any>) => (field === 'id' ? key.get('id') : key.get('upc')),
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: lists,
          merge: {
            Product: { entryPoints: [{ selectionSet: '{ id }' }, { selectionSet: '{ upc }' }] },
          },
        },
        {
          schema: names,
          merge: {
            Product: { entryPoints: [entryPoint('id', 'byKeys'), entryPoint('upc', 'byKeys')] },
          },
        },
      ],
    });
    const result = await graphql({ schema, source: '{ products { name } }' });
    expect(result).toEqual({ data: { products: [{ name: 'id 1' }, { name: 'id 2' }] } });
  });

  it('keeps a cache key for a key that cannot be serialized', () => {
    const byId = (key: { id: string }) => key.id;
    const other = (key: { id: string }) => `other ${key.id}`;
    const shared = createSharedCacheKeyFn([byId, other]);
    const key: Record<string, unknown> = { id: '1' };
    key.self = key;
    expect(() => getRepresentationIdentity(key)).toThrow(TypeError);
    shared.rememberKey(key, byId);
    const cacheKey = shared.cacheKeyFn(key);
    expect(shared.cacheKeyFn(key)).toBe(cacheKey);
    shared.rememberKey(key, other);
    expect(shared.cacheKeyFn(key)).not.toBe(cacheKey);
  });

  it('tells symbol cache keys apart by identity', () => {
    const first = Symbol('entity');
    const registered = Symbol.for('stitch-entity');
    let symbol = first;
    const own = () => symbol;
    const shared = createSharedCacheKeyFn([own, (key: { id: string }) => key.id]);
    const key = { id: '1' };
    shared.rememberKey(key, own);
    const cacheKeyOf = (value: symbol) => {
      symbol = value;
      return shared.cacheKeyFn(key);
    };
    expect(cacheKeyOf(first)).toBe(cacheKeyOf(first));
    expect(cacheKeyOf(first)).not.toBe(cacheKeyOf(Symbol('entity')));
    expect(cacheKeyOf(registered)).toBe(cacheKeyOf(Symbol.for('stitch-entity')));
    expect(cacheKeyOf(registered)).not.toBe(cacheKeyOf(Symbol.for('stitch-other')));
  });

  it('keeps symbol keys apart', () => {
    const own = (key: unknown) => key;
    const shared = createSharedCacheKeyFn([own, (key: { id: string }) => key.id]);
    const first = Symbol('entity');
    shared.rememberKey(first, own);
    expect(shared.cacheKeyFn(first)).toBe(shared.cacheKeyFn(first));
    expect(shared.cacheKeyFn(first)).not.toBe(shared.cacheKeyFn(Symbol('entity')));
    expect(shared.cacheKeyFn(Symbol.for('stitch-entity'))).toBe(
      shared.cacheKeyFn(Symbol.for('stitch-entity')),
    );
  });

  it('keeps function keys and function cache keys apart', () => {
    const own = (key: Map<string, unknown>) => key.get('id');
    const callable = (key: () => number) => key;
    const shared = createSharedCacheKeyFn([own, callable]);
    const first = new Map([['id', () => 1]]);
    const second = new Map([['id', () => 1]]);
    shared.rememberKey(first, own);
    shared.rememberKey(second, own);
    expect(shared.cacheKeyFn(first)).toBe(shared.cacheKeyFn(first));
    expect(shared.cacheKeyFn(first)).not.toBe(shared.cacheKeyFn(second));
    const key = () => 1;
    shared.rememberKey(key, callable);
    expect(shared.cacheKeyFn(key)).toBe(shared.cacheKeyFn(key));
  });
});
