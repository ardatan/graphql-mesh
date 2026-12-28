import { Kind, parse, type SelectionSetNode } from 'graphql';
import { Subschema } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import {
  createMultiEntryMergedTypeResolver,
  overlayMergedTypeEntryPoint,
} from '../src/createMergedTypeResolver.js';

const selectionSet: SelectionSetNode = {
  kind: Kind.SELECTION_SET,
  selections: [
    {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'name' },
    },
  ],
};

describe('createMultiEntryMergedTypeResolver', () => {
  it('overlays parent merge defaults onto each entryPoint', () => {
    const overlay = overlayMergedTypeEntryPoint(
      {
        argsFromKeys: keys => ({ ids: keys }),
        valuesFromResults: results => results,
        dataLoaderOptions: { cache: false },
        entryPoints: [
          { selectionSet: '{ id }', fieldName: 'byId' },
          { selectionSet: '{ upc }', fieldName: 'byUpc' },
        ],
      },
      { selectionSet: '{ upc }', fieldName: 'byUpc' },
    );
    expect(overlay.fieldName).toBe('byUpc');
    expect(overlay.selectionSet).toBe('{ upc }');
    expect(overlay.argsFromKeys?.(['a'])).toEqual({ ids: ['a'] });
    expect(overlay.dataLoaderOptions).toEqual({ cache: false });
  });

  it('inherits parent argsFromKeys when building entry resolvers', async () => {
    const byIdCalls: any[] = [];
    const byUpcCalls: any[] = [];
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          upc: String
          name: String
        }
        type Query {
          byId(ids: [ID!]!): [Product]!
          byUpc(upcs: [String!]!): [Product]!
        }
      `,
      resolvers: {
        Query: {
          byId: (_root, args) => {
            byIdCalls.push(args);
            expect(args).toEqual({ ids: ['1'] });
            return [{ id: '1', name: 'from-id' }];
          },
          byUpc: (_root, args) => {
            byUpcCalls.push(args);
            expect(args).toEqual({ upcs: ['u1'] });
            return [{ id: '1', upc: 'u1', name: 'from-upc' }];
          },
        },
      },
    });
    const subschema = new Subschema({ schema });
    const resolver = createMultiEntryMergedTypeResolver({
      argsFromKeys: keys => ({ ids: keys }),
      entryPoints: [
        {
          selectionSet: '{ id }',
          fieldName: 'byId',
          key: (obj: { id?: string }) => obj.id,
          // inherits parent argsFromKeys → { ids }
        },
        {
          selectionSet: '{ upc }',
          fieldName: 'byUpc',
          // entry-level argsFromKeys takes precedence over parent
          argsFromKeys: keys => ({ upcs: keys }),
          key: (obj: { upc?: string }) => obj.upc,
        },
      ],
    });
    expect(resolver).toBeDefined();
    const info = {
      returnType: schema.getType('Product'),
      schema,
      operation: parse('query { __typename }').definitions[0],
      fieldNodes: [],
      fragments: {},
      variableValues: {},
      parentType: schema.getQueryType()!,
      path: { key: 'product', typename: 'Query', prev: undefined },
      rootValue: undefined,
      fieldName: 'product',
    } as any;
    const upcResult = await resolver!(
      { upc: 'u1' },
      {},
      info,
      subschema,
      selectionSet,
      undefined,
      schema.getType('Product') as any,
      true,
    );
    expect(upcResult).toMatchObject({ name: 'from-upc' });
    expect(byUpcCalls.length).toBeGreaterThanOrEqual(1);

    const idResult = await resolver!(
      { id: '1' },
      {},
      info,
      subschema,
      selectionSet,
      undefined,
      schema.getType('Product') as any,
      true,
    );
    expect(idResult).toMatchObject({ name: 'from-id' });
    expect(byIdCalls.length).toBeGreaterThanOrEqual(1);
  });

  it('honors custom resolve on an entryPoint', async () => {
    let customCalls = 0;
    const custom = async () => {
      customCalls++;
      return { id: '1', name: 'custom' };
    };
    const resolver = createMultiEntryMergedTypeResolver({
      entryPoints: [
        {
          selectionSet: '{ id }',
          resolve: custom,
        },
        {
          selectionSet: '{ upc }',
          fieldName: 'byUpc',
          key: (obj: { upc?: string }) => obj.upc,
          argsFromKeys: keys => ({ upcs: keys }),
        },
      ],
    });
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          upc: String
          name: String
        }
        type Query {
          byUpc(upcs: [String!]!): [Product]!
        }
      `,
    });
    const subschema = new Subschema({ schema });
    const info = {
      returnType: schema.getType('Product'),
      schema,
      operation: parse('query { __typename }').definitions[0],
      fieldNodes: [],
      fragments: {},
      variableValues: {},
      parentType: schema.getQueryType()!,
      path: { key: 'product', typename: 'Query', prev: undefined },
      rootValue: undefined,
      fieldName: 'product',
    } as any;
    const result = await resolver!(
      { id: '1' },
      {},
      info,
      subschema,
      selectionSet,
      undefined,
      schema.getType('Product') as any,
      true,
    );
    expect(customCalls).toBeGreaterThanOrEqual(1);
    expect(result).toEqual({ id: '1', name: 'custom' });
  });

  it('does not mix up parents that have different keys in one batch', async () => {
    const batches: any[] = [];
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input ProductKey {
          id: ID
          upc: ID
        }
        type Product {
          name: String
        }
        type Query {
          byKeys(keys: [ProductKey!]!): [Product]!
        }
      `,
      resolvers: {
        Query: {
          byKeys: (_root, { keys }: { keys: Array<{ id?: string; upc?: string }> }) => {
            batches.push(keys);
            return keys.map(({ id, upc }) => ({ name: `name of ${id ?? upc}` }));
          },
        },
      },
    });
    const entryPoint = (field: 'id' | 'upc') => ({
      selectionSet: `{ ${field} }`,
      fieldName: 'byKeys',
      key: (parent: Record<string, any>) => ({ [field]: parent[field] }),
      argsFromKeys: (keys: readonly any[]) => ({ keys }),
      dataLoaderOptions: { cacheKeyFn: (key: Record<string, any>) => key[field] ?? '' },
    });
    const resolver = createMultiEntryMergedTypeResolver({
      entryPoints: [entryPoint('id'), entryPoint('upc')],
    })!;
    const context = {};
    const info = {
      returnType: schema.getType('Product'),
      schema,
      operation: parse('query { __typename }').definitions[0],
      fieldNodes: [],
      fragments: {},
      variableValues: {},
      parentType: schema.getQueryType()!,
      path: { key: 'product', typename: 'Query', prev: undefined },
      rootValue: undefined,
      fieldName: 'product',
    } as any;
    const subschema = new Subschema({ schema });
    const results = await Promise.all(
      [{ upc: 'a' }, { id: '1' }, { id: '2' }, { id: '1' }].map(parent =>
        resolver(
          parent,
          context,
          info,
          subschema,
          selectionSet,
          undefined,
          schema.getType('Product') as any,
          true,
        ),
      ),
    );
    expect(results.map(result => result.name)).toEqual([
      'name of a',
      'name of 1',
      'name of 2',
      'name of 1',
    ]);
    expect(batches).toEqual([[{ upc: 'a' }, { id: '1' }, { id: '2' }]]);
  });

  it.each([
    { loader: 'its own loader', upcField: 'byUpc' },
    { loader: 'a shared loader', upcField: 'byKeys' },
  ])('uses the cache key function of each entry point with $loader', async ({ upcField }) => {
    const batches: any[] = [];
    const resolveKeys = (
      _root: unknown,
      { keys }: { keys: Array<{ id?: string; upc?: string }> },
    ) => {
      batches.push(keys);
      return keys.map(({ id, upc }) => ({ name: id ? `id ${id}` : `upc ${upc}` }));
    };
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input ProductKey {
          id: ID
          upc: ID
        }
        type Product {
          name: String
        }
        type Query {
          byKeys(keys: [ProductKey!]!): [Product]!
          byUpc(keys: [ProductKey!]!): [Product]!
        }
      `,
      resolvers: { Query: { byKeys: resolveKeys, byUpc: resolveKeys } },
    });
    // A `Map` has no fields to compare, so only the configured function can tell two keys apart.
    const entryPoint = (field: 'id' | 'upc', fieldName: string) => ({
      selectionSet: `{ ${field} }`,
      fieldName,
      key: (parent: Record<string, any>) => new Map([[field, parent[field]]]),
      argsFromKeys: (keys: readonly any[]) => ({ keys: keys.map(key => Object.fromEntries(key)) }),
      dataLoaderOptions: { cacheKeyFn: (key: Map<string, any>) => key.get(field) },
    });
    const resolver = createMultiEntryMergedTypeResolver({
      entryPoints: [entryPoint('id', 'byKeys'), entryPoint('upc', upcField)],
    })!;
    const context = {};
    const info = {
      returnType: schema.getType('Product'),
      schema,
      operation: parse('query { __typename }').definitions[0],
      fieldNodes: [],
      fragments: {},
      variableValues: {},
      parentType: schema.getQueryType()!,
      path: { key: 'product', typename: 'Query', prev: undefined },
      rootValue: undefined,
      fieldName: 'product',
    } as any;
    const subschema = new Subschema({ schema });
    const results = await Promise.all(
      [{ id: '1' }, { id: '2' }, { upc: '1' }, { upc: '2' }, { id: '2' }, { upc: '1' }].map(
        parent =>
          resolver(
            parent,
            context,
            info,
            subschema,
            selectionSet,
            undefined,
            schema.getType('Product') as any,
            true,
          ),
      ),
    );
    expect(results.map(result => result.name)).toEqual([
      'id 1',
      'id 2',
      'upc 1',
      'upc 2',
      'id 2',
      'upc 1',
    ]);
    expect(batches.flat()).toEqual([{ id: '1' }, { id: '2' }, { upc: '1' }, { upc: '2' }]);
    expect(batches).toHaveLength(upcField === 'byKeys' ? 1 : 2);
  });
});
