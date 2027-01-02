import { setTimeout } from 'timers/promises';
import { parse, print } from 'graphql';
import _ from 'lodash';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { wrapSchema } from '@graphql-tools/wrap';
import { stitchSchemas } from '../../src/index.js';

describe('SubschemaConfig.defer - forward @defer to subgraph', () => {
  it('streams nested deferred fields from a defer-capable subgraph', async () => {
    const { promise: slowGate, resolve: releaseSlow } = Promise.withResolvers<void>();
    const subgraphRequests: string[] = [];
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Something {
          fastField: String!
          slowField: String
        }
        type Query {
          something: Something
        }
      `,
      resolvers: {
        Query: { something: () => ({}) },
        Something: {
          fastField: () => 'fast',
          slowField: async () => {
            await slowGate;
            return 'slow';
          },
        },
      },
    });

    const baseExecutor = executorFromSchema(schema);
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          // Forward @defer; patches come back via IncrementalReceiver
          defer: true,
          executor: request => {
            subgraphRequests.push(
              typeof request.document === 'string' ? request.document : print(request.document),
            );
            return baseExecutor(request);
          },
        },
      ],
    });

    try {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            something {
              fastField
              ... @defer {
                slowField
              }
            }
          }
        `),
      });

      expect(isAsyncIterable(result)).toBe(true);
      const iterator = (result as AsyncIterable<unknown>)[Symbol.asyncIterator]();
      const first = await iterator.next();
      expect(first.value).toMatchObject({
        data: { something: { fastField: 'fast' } },
        hasNext: true,
      });
      // Subgraph must receive a forwarded @defer selection.
      expect(subgraphRequests.some(q => q.includes('@defer'))).toBe(true);

      releaseSlow();
      const values: unknown[] = [first.value];
      while (true) {
        const next = await iterator.next();
        if (next.done) break;
        values.push(next.value);
      }

      const hasDeferredSlow = values.some((chunk: any) =>
        (chunk?.incremental ?? []).some(
          (p: any) =>
            Array.isArray(p.path) && p.path[0] === 'something' && p.data?.slowField === 'slow',
        ),
      );
      expect(hasDeferredSlow).toBe(true);
    } finally {
      releaseSlow();
    }
  });

  it('streams nested list fields from a defer-capable subgraph', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Object {
          test: [String]
        }
        type Query {
          object: Object
        }
      `,
      resolvers: {
        Query: { object: () => ({}) },
        Object: {
          test: async function* () {
            yield 'test1';
            await setTimeout(40);
            yield 'test2';
            await setTimeout(40);
            yield 'test3';
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
        },
      ],
    });

    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          object {
            test @stream(initialCount: 1)
          }
        }
      `),
    });

    expect(isAsyncIterable(result)).toBe(true);
    const values: unknown[] = [];
    for await (const v of result as AsyncIterable<unknown>) {
      values.push(v);
    }

    expect(values[0]).toMatchObject({
      data: { object: { test: ['test1'] } },
      hasNext: true,
    });

    const merged: string[] = [];
    for (const value of values) {
      const v = value as {
        data?: { object?: { test?: string[] } };
        incremental?: Array<{
          items?: string[];
          path?: Array<string | number>;
        }>;
      };
      if (v.data?.object?.test) {
        for (const item of v.data.object.test) {
          if (!merged.includes(item)) merged.push(item);
        }
      }
      if (v.incremental) {
        for (const patch of v.incremental) {
          if (patch.items) merged.push(...patch.items);
        }
      }
    }
    expect(merged).toEqual(['test1', 'test2', 'test3']);
  });

  it('streams nested object list items from a defer-capable subgraph', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label: String!
        }
        type Box {
          items: [Item!]!
        }
        type Query {
          box: Box
        }
      `,
      resolvers: {
        Query: { box: () => ({}) },
        Box: {
          items: async function* () {
            yield { id: '1', label: 'one' };
            await setTimeout(30);
            yield { id: '2', label: 'two' };
            await setTimeout(30);
            yield { id: '3', label: 'three' };
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: executorFromSchema(schema),
        },
      ],
    });

    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          box {
            items @stream(initialCount: 1) {
              id
              label
            }
          }
        }
      `),
    });

    expect(isAsyncIterable(result)).toBe(true);
    const values: Array<{
      data?: { box?: { items?: Array<{ id: string; label: string }> } };
      incremental?: Array<{
        items?: Array<{ id: string; label: string }>;
        path?: Array<string | number>;
      }>;
    }> = [];
    for await (const v of result as AsyncIterable<(typeof values)[number]>) {
      values.push(v);
    }

    expect(values[0]).toMatchObject({
      data: { box: { items: [{ id: '1', label: 'one' }] } },
      hasNext: true,
    });

    const merged: Array<{ id: string; label: string } | null | undefined> = [
      ...(values[0]?.data?.box?.items ?? []),
    ];
    const seenIndexes = new Set<number>();
    for (const value of values.slice(1)) {
      for (const patch of value.incremental ?? []) {
        expect(patch.path?.[0]).toBe('box');
        expect(patch.path?.[1]).toBe('items');
        const startIndex = typeof patch.path?.[2] === 'number' ? patch.path[2] : merged.length;
        expect(seenIndexes.has(startIndex)).toBe(false);
        seenIndexes.add(startIndex);
        const items = patch.items ?? [];
        for (let i = 0; i < items.length; i++) {
          merged[startIndex + i] = items[i];
        }
      }
    }
    expect(merged).toEqual([
      { id: '1', label: 'one' },
      { id: '2', label: 'two' },
      { id: '3', label: 'three' },
    ]);
  });

  it('delivers deferred fields for every item of a nested list', async () => {
    const subgraphRequests: string[] = [];
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          slowField: String
        }
        type Box {
          items: [Item!]!
        }
        type Query {
          box: Box
        }
      `,
      resolvers: {
        Query: {
          box: () => ({ items: [{ id: '1' }, { id: '2' }, { id: '3' }] }),
        },
        Item: {
          slowField: async ({ id }: { id: string }) => {
            await setTimeout(20);
            return `slow-${id}`;
          },
        },
      },
    });

    const baseExecutor = executorFromSchema(schema);
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: request => {
            subgraphRequests.push(
              typeof request.document === 'string' ? request.document : print(request.document),
            );
            return baseExecutor(request);
          },
        },
      ],
    });

    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          box {
            items {
              id
              ... @defer {
                slowField
              }
            }
          }
        }
      `),
    });

    expect(isAsyncIterable(result)).toBe(true);
    const values: Array<{
      data?: unknown;
      incremental?: Array<{ data?: unknown; path?: Array<string | number> }>;
      hasNext?: boolean;
    }> = [];
    for await (const v of result as AsyncIterable<(typeof values)[number]>) {
      values.push(v);
    }

    expect(subgraphRequests.some(q => q.includes('@defer'))).toBe(true);
    expect(values[0]).toMatchObject({
      data: { box: { items: [{ id: '1' }, { id: '2' }, { id: '3' }] } },
      hasNext: true,
    });
    expect(
      values
        .flatMap(v => v.incremental ?? [])
        .sort((a, b) => Number(a.path?.[2]) - Number(b.path?.[2])),
    ).toEqual([
      { data: { slowField: 'slow-1' }, path: ['box', 'items', 0] },
      { data: { slowField: 'slow-2' }, path: ['box', 'items', 1] },
      { data: { slowField: 'slow-3' }, path: ['box', 'items', 2] },
    ]);
  });

  it('delivers every patch when the subgraph sends several in one chunk', async () => {
    const { promise: slowFieldsReleased, resolve: releaseSlowFields } =
      Promise.withResolvers<void>();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          slowField: String
        }
        type Query {
          items: [Item!]!
        }
      `,
      resolvers: {
        Query: {
          items: () => [{ id: '1' }, { id: '2' }, { id: '3' }],
        },
        Item: {
          slowField: async ({ id }: { id: string }) => {
            await slowFieldsReleased;
            return `slow-${id}`;
          },
        },
      },
    });

    const subgraphExecutor = executorFromSchema(schema);
    const subgraphChunks: Array<{ incremental?: ReadonlyArray<unknown> }> = [];
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema,
          defer: true,
          executor: async request => {
            const result = await subgraphExecutor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const chunk of result) {
                subgraphChunks.push(chunk);
                yield chunk;
              }
            })();
          },
        },
      ],
    });

    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(/* GraphQL */ `
        query {
          items {
            id
            ... @defer {
              slowField
            }
          }
        }
      `),
    });

    expect(isAsyncIterable(result)).toBe(true);
    const values: Array<{
      incremental?: Array<{ data?: unknown; path?: Array<string | number> }>;
    }> = [];
    for await (const v of result as AsyncIterable<(typeof values)[number]>) {
      values.push(v);
      if (values.length === 1) {
        releaseSlowFields();
      }
    }

    expect(subgraphChunks.at(-1)?.incremental).toHaveLength(3);
    expect(
      values
        .flatMap(v => v.incremental ?? [])
        .sort((a, b) => Number(a.path?.[1]) - Number(b.path?.[1])),
    ).toEqual([
      { data: { slowField: 'slow-1' }, path: ['items', 0] },
      { data: { slowField: 'slow-2' }, path: ['items', 1] },
      { data: { slowField: 'slow-3' }, path: ['items', 2] },
    ]);
  });

  /**
   * wrapSchema over a stitched schema, forward `@defer`, nested `@defer` on a
   * field merged from another subgraph. Flat object covers the recursion /
   * forward path without list noise; connection paths (`assets.edges.<i>.node`)
   * cover list merge + multi-patch hasNext under the reporter shape.
   */
  describe('selections that are deferred completely', () => {
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String
        }
        type Query {
          product: Product
          productsByIds(ids: [ID!]!): [Product]
        }
        type Mutation {
          updateProduct: Product
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: '1', name: 'Bolt' }),
          productsByIds: (_root, { ids }) => ids.map((id: string) => ({ id, name: 'Bolt' })),
        },
        Mutation: { updateProduct: () => ({ id: '1', name: 'Bolt' }) },
      },
    });
    const prices = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          price: Int
        }
        type Query {
          pricesByIds(ids: [ID!]!): [Product]
        }
      `,
      resolvers: {
        Query: { pricesByIds: (_root, { ids }) => ids.map((id: string) => ({ id, price: 10 })) },
      },
    });
    const merge = (fieldName: string) => ({
      Product: {
        selectionSet: '{ id }',
        fieldName,
        key: ({ id }: { id: string }) => id,
        argsFromKeys: (ids: readonly string[]) => ({ ids }),
      },
    });

    it.each([
      ['query', '{ product { ... @defer { name } } }', { product: { name: 'Bolt' } }],
      [
        'field of another subgraph',
        '{ product { ... @defer { price } } }',
        { product: { price: 10 } },
      ],
      [
        'mutation',
        'mutation { updateProduct { ... @defer { name } } }',
        { updateProduct: { name: 'Bolt' } },
      ],
      [
        'mutation with data for the first payload',
        'mutation { updateProduct { id ... @defer { name } } }',
        { updateProduct: { id: '1', name: 'Bolt' } },
      ],
    ])('%s', async (_name, query, expected) => {
      const subgraphRequests: string[] = [];
      const productsExecutor = executorFromSchema(products);
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: products,
            defer: true,
            executor: request => {
              subgraphRequests.push(print(request.document));
              return productsExecutor(request);
            },
            merge: merge('productsByIds'),
          },
          { schema: prices, defer: true, merge: merge('pricesByIds') },
        ],
      });
      const result = await normalizedExecutor({ schema, document: parse(query) });
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      expect(values[0]?.hasNext).toBe(true);
      if (query.includes('updateProduct { ... @defer')) {
        expect(values[0]?.data).toEqual({ updateProduct: {} });
        expect(
          values
            .slice(1)
            .some(value => value.incremental?.some(patch => patch.data?.name === 'Bolt')),
        ).toBe(true);
      }
      if (query.includes('updateProduct { id ... @defer')) {
        expect(values[0]?.data).toEqual({ updateProduct: { id: '1' } });
        expect(
          values
            .slice(1)
            .some(value => value.incremental?.some(patch => patch.data?.name === 'Bolt')),
        ).toBe(true);
      }
      const data = {};
      for (const value of values) {
        _.merge(data, value.data);
        for (const { data: patch, path = [] } of value.incremental ?? []) {
          _.merge(path.length ? _.get(data, path) : data, patch);
        }
      }
      expect(data).toEqual(expected);
      expect(subgraphRequests).toHaveLength(1);
    });
  });

  describe('wrapSchema over stitch (merged field under connection path)', () => {
    function buildMergedObjectStitch() {
      const schema1 = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            field1: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: (_: unknown, { id }: { id: string }) => ({
              id,
              field1: 'field1',
            }),
          },
        },
      });
      const schema2 = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            field2: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(15);
              return { id, field2: 'field2' };
            },
          },
        },
      });
      return stitchSchemas({
        subschemas: [
          {
            schema: schema1,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: schema2,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });
    }

    function buildConnectionStitch(opts?: { gateDescriptions?: Promise<void> }) {
      const catalog = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Asset {
            id: ID!
            name: String!
          }
          type AssetEdge {
            node: Asset!
          }
          type AssetConnection {
            edges: [AssetEdge!]!
          }
          type Query {
            assets: AssetConnection!
            asset(id: ID!): Asset
          }
        `,
        resolvers: {
          Query: {
            assets: () => ({
              edges: [
                { node: { id: '1', name: 'alpha' } },
                { node: { id: '2', name: 'beta' } },
                { node: { id: '3', name: 'gamma' } },
              ],
            }),
            asset: (_: unknown, { id }: { id: string }) => ({
              id,
              name: `name-${id}`,
            }),
          },
        },
      });
      const descriptions = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Asset {
            id: ID!
            description: String
          }
          type Query {
            asset(id: ID!): Asset
          }
        `,
        resolvers: {
          Query: {
            asset: async (_: unknown, { id }: { id: string }) => {
              if (opts?.gateDescriptions) {
                await opts.gateDescriptions;
              } else {
                await setTimeout(20);
              }
              return { id, description: `desc-${id}` };
            },
          },
        },
      });
      return stitchSchemas({
        subschemas: [
          {
            schema: catalog,
            merge: {
              Asset: {
                selectionSet: '{ id }',
                fieldName: 'asset',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: descriptions,
            merge: {
              Asset: {
                selectionSet: '{ id }',
                fieldName: 'asset',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });
    }

    async function collect(result: unknown) {
      const values: Array<{
        data?: unknown;
        incremental?: Array<{
          data?: unknown;
          path?: Array<string | number>;
          errors?: ReadonlyArray<{ message: string; path?: ReadonlyArray<string | number> }>;
        }>;
        hasNext?: boolean;
      }> = [];
      if (!isAsyncIterable(result)) {
        values.push(result as (typeof values)[number]);
        return values;
      }
      for await (const v of result) {
        values.push(v as (typeof values)[number]);
      }
      return values;
    }

    function patchesOf(values: Awaited<ReturnType<typeof collect>>) {
      return values.flatMap(v => v.incremental ?? []);
    }

    function patchErrors(values: Awaited<ReturnType<typeof collect>>) {
      return patchesOf(values).flatMap(p => p.errors ?? []);
    }

    it('without defer:true resolves a deferred field from another subschema without stack overflow', async () => {
      const stitched = buildMergedObjectStitch();
      const wrapped = wrapSchema({ schema: stitched });

      const result = await normalizedExecutor({
        schema: wrapped,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              id
              field1
              ... @defer {
                field2
              }
            }
          }
        `),
      });

      const values = await collect(result);
      expect(values[0]).toMatchObject({
        data: { object: { id: '1', field1: 'field1' } },
        hasNext: true,
      });
      expect(
        patchesOf(values).some(
          p => (p.data as { field2?: string } | undefined)?.field2 === 'field2',
        ),
      ).toBe(true);
      expect(patchErrors(values).map(e => e.message)).not.toContain(
        'Maximum call stack size exceeded',
      );
      expect(patchErrors(values)).toEqual([]);
    });

    it('with defer:true forwards nested @defer and delivers the merged field', async () => {
      const stitched = buildMergedObjectStitch();
      const subgraphRequests: string[] = [];
      const baseExecutor = executorFromSchema(stitched);
      const wrapped = wrapSchema({
        schema: stitched,
        defer: true,
        executor: request => {
          subgraphRequests.push(
            typeof request.document === 'string' ? request.document : print(request.document),
          );
          return baseExecutor(request);
        },
      });

      const result = await normalizedExecutor({
        schema: wrapped,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              id
              field1
              ... @defer {
                field2
              }
            }
          }
        `),
      });

      const values = await collect(result);
      expect(subgraphRequests.some(q => q.includes('@defer'))).toBe(true);
      expect(
        patchesOf(values).some(
          p => (p.data as { field2?: string } | undefined)?.field2 === 'field2',
        ),
      ).toBe(true);
      expect(patchErrors(values)).toEqual([]);
    });

    it('keeps a nested-source subgraph error on the deferred field path', async () => {
      const store = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            part: Part
          }
          type Part {
            id: ID!
          }
        `,
        resolvers: { Query: { part: () => ({ id: '1' }) } },
      });
      const catalog = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            partById(id: ID!): Part
          }
          type Part {
            id: ID!
            nick: String
          }
        `,
        resolvers: {
          Query: { partById: (_, { id }: { id: string }) => ({ id, nick: null }) },
          Part: {
            nick: () => {
              throw new Error('nick failed');
            },
          },
        },
      });
      const inner = stitchSchemas({
        subschemas: [
          store,
          {
            schema: catalog,
            merge: {
              Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
            },
          },
        ],
      });
      const wrapped = wrapSchema({ schema: inner });
      const prices = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            partById(id: ID!): Part
          }
          type Part {
            id: ID!
            price: Int
          }
        `,
        resolvers: { Query: { partById: (_, { id }: { id: string }) => ({ id, price: 1 }) } },
      });
      const schema = stitchSchemas({
        subschemas: [
          { schema: wrapped },
          {
            schema: prices,
            merge: {
              Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
            },
          },
        ],
      });
      const result = await normalizedExecutor({
        schema,
        document: parse('{ part { id ... @defer { nick } } }'),
      });
      const values = await collect(result);
      expect(
        patchErrors(values).map(error => ({ message: error.message, path: error.path })),
      ).toEqual([{ message: 'nick failed', path: ['part', 'nick'] }]);
    });

    it('without defer:true honours merge override for a deferred nonUnique field', async () => {
      // `shared` lives on both subschemas (nonUniqueFields). Hard-coding
      // candidates[0] would always return from-a; override on B must win.
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            fieldA: String
            shared: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: (_: unknown, { id }: { id: string }) => ({
              id,
              fieldA: 'a',
              shared: 'from-a',
            }),
          },
        },
      });
      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            id: ID!
            shared: String
          }
          type Query {
            object(id: ID!): Object
          }
        `,
        resolvers: {
          Query: {
            object: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(10);
              return { id, shared: 'from-b' };
            },
          },
        },
      });
      const stitched = stitchSchemas({
        subschemas: [
          {
            schema: schemaA,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: schemaB,
            merge: {
              Object: {
                selectionSet: '{ id }',
                fieldName: 'object',
                args: ({ id }: { id: string }) => ({ id }),
                fields: {
                  shared: {
                    override: () => true,
                  },
                },
              },
            },
          },
        ],
      });
      const wrapped = wrapSchema({ schema: stitched });

      const result = await normalizedExecutor({
        schema: wrapped,
        // Override handlers are memoized on context; pass a real object.
        contextValue: {},
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              id
              fieldA
              ... @defer {
                shared
              }
            }
          }
        `),
      });

      const values = await collect(result);
      expect(
        patchesOf(values).some(
          p => (p.data as { shared?: string } | undefined)?.shared === 'from-b',
        ),
      ).toBe(true);
      expect(patchErrors(values)).toEqual([]);
    });

    it('delivers deferred merged fields for every connection edge node', async () => {
      const stitched = buildConnectionStitch();
      const wrapped = wrapSchema({
        schema: stitched,
        defer: true,
        executor: executorFromSchema(stitched),
      });

      const result = await normalizedExecutor({
        schema: wrapped,
        document: parse(/* GraphQL */ `
          query {
            assets {
              edges {
                node {
                  id
                  name
                  ... @defer {
                    description
                  }
                }
              }
            }
          }
        `),
      });

      const values = await collect(result);
      expect(values[0]).toMatchObject({
        data: {
          assets: {
            edges: [
              { node: { id: '1', name: 'alpha' } },
              { node: { id: '2', name: 'beta' } },
              { node: { id: '3', name: 'gamma' } },
            ],
          },
        },
        hasNext: true,
      });
      expect(
        patchesOf(values)
          .filter(p => (p.data as { description?: string } | undefined)?.description != null)
          .sort((a, b) => Number(a.path?.[2]) - Number(b.path?.[2])),
      ).toEqual([
        {
          data: { description: 'desc-1' },
          path: ['assets', 'edges', 0, 'node'],
        },
        {
          data: { description: 'desc-2' },
          path: ['assets', 'edges', 1, 'node'],
        },
        {
          data: { description: 'desc-3' },
          path: ['assets', 'edges', 2, 'node'],
        },
      ]);
      expect(patchErrors(values)).toEqual([]);
    });

    it('delivers every connection-node patch when several arrive in one chunk', async () => {
      const { promise: gate, resolve: release } = Promise.withResolvers<void>();
      const stitched = buildConnectionStitch({ gateDescriptions: gate });
      const subgraphExecutor = executorFromSchema(stitched);
      const subgraphChunks: Array<{ incremental?: ReadonlyArray<unknown> }> = [];
      const wrapped = wrapSchema({
        schema: stitched,
        defer: true,
        executor: async request => {
          const result = await subgraphExecutor(request);
          if (!isAsyncIterable(result)) {
            return result;
          }
          return (async function* () {
            for await (const chunk of result) {
              subgraphChunks.push(chunk);
              yield chunk;
            }
          })();
        },
      });

      const result = await normalizedExecutor({
        schema: wrapped,
        document: parse(/* GraphQL */ `
          query {
            assets {
              edges {
                node {
                  id
                  ... @defer {
                    description
                  }
                }
              }
            }
          }
        `),
      });

      const values: Awaited<ReturnType<typeof collect>> = [];
      for await (const v of result as AsyncIterable<(typeof values)[number]>) {
        values.push(v);
        if (values.length === 1) {
          release();
        }
      }

      expect(subgraphChunks.some(chunk => (chunk.incremental?.length ?? 0) >= 2)).toBe(true);
      expect(
        patchesOf(values)
          .filter(p => (p.data as { description?: string } | undefined)?.description != null)
          .sort((a, b) => Number(a.path?.[2]) - Number(b.path?.[2])),
      ).toEqual([
        {
          data: { description: 'desc-1' },
          path: ['assets', 'edges', 0, 'node'],
        },
        {
          data: { description: 'desc-2' },
          path: ['assets', 'edges', 1, 'node'],
        },
        {
          data: { description: 'desc-3' },
          path: ['assets', 'edges', 2, 'node'],
        },
      ]);
      expect(patchErrors(values)).toEqual([]);
    });

    it('without defer:true resolves deferred merged fields under connection edges without stack overflow', async () => {
      const stitched = buildConnectionStitch();
      const wrapped = wrapSchema({ schema: stitched });

      const result = await normalizedExecutor({
        schema: wrapped,
        document: parse(/* GraphQL */ `
          query {
            assets {
              edges {
                node {
                  id
                  name
                  ... @defer {
                    description
                  }
                }
              }
            }
          }
        `),
      });

      const values = await collect(result);
      expect(patchErrors(values).map(e => e.message)).not.toContain(
        'Maximum call stack size exceeded',
      );
      expect(
        patchesOf(values)
          .filter(p => (p.data as { description?: string } | undefined)?.description != null)
          .sort((a, b) => Number(a.path?.[2]) - Number(b.path?.[2])),
      ).toEqual([
        {
          data: { description: 'desc-1' },
          path: ['assets', 'edges', 0, 'node'],
        },
        {
          data: { description: 'desc-2' },
          path: ['assets', 'edges', 1, 'node'],
        },
        {
          data: { description: 'desc-3' },
          path: ['assets', 'edges', 2, 'node'],
        },
      ]);
      expect(patchErrors(values)).toEqual([]);
    });
  });
});

describe('forwarded @defer with aliases that take the name of a merge key', () => {
  const store = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        shelf: Shelf
      }
      type Shelf {
        part: Part
      }
      type Part {
        num: ID!
        label: String
        retired: String
      }
    `,
    resolvers: {
      Query: { shelf: () => ({ part: { num: 'p1' } }) },
      Part: {
        label: ({ num }) => setTimeout(1, `Label ${num}`),
        retired: async ({ num }) => {
          await setTimeout(1);
          throw new Error(`No retirement data for ${num}`);
        },
      },
    },
  });
  const catalog = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        partByNum(num: ID!): Part
      }
      type Part {
        num: ID!
        name: String
      }
    `,
    resolvers: {
      Query: { partByNum: (_, { num }) => ({ num, name: `Name ${num}` }) },
    },
  });
  const schema = stitchSchemas({
    subschemas: [
      { schema: store, defer: true },
      {
        schema: catalog,
        merge: {
          Part: { selectionSet: '{ num }', fieldName: 'partByNum', args: ({ num }) => ({ num }) },
        },
      },
    ],
  });

  async function patchesFor(query: string) {
    const result = await normalizedExecutor({ schema, document: parse(query) });
    const patches: any[] = [];
    for await (const { incremental } of result as AsyncIterable<any>) {
      patches.push(...(incremental ?? []));
    }
    return patches;
  }

  it('returns the client field from a patch', async () => {
    expect(
      await patchesFor('{ shelf { part { name ... @defer { num: label key: num } } } }'),
    ).toEqual([{ path: ['shelf', 'part'], data: { num: 'Label p1', key: 'p1' } }]);
  });

  it('returns the client field below a deferred object', async () => {
    expect(await patchesFor('{ shelf { __typename ... @defer { part { num: label } } } }')).toEqual(
      [{ path: ['shelf'], data: { part: { num: 'Label p1' } } }],
    );
  });

  it('reports an error in a patch under the name the client used', async () => {
    const [patch, ...others] = await patchesFor(
      '{ shelf { part { name ... @defer { num: retired } } } }',
    );
    expect(others).toEqual([]);
    expect(patch).toMatchObject({ path: ['shelf', 'part'], data: { num: null } });
    expect(patch.errors.map(({ message, path }: any) => ({ message, path }))).toEqual([
      { message: 'No retirement data for p1', path: ['shelf', 'part', 'num'] },
    ]);
  });

  it('gives onLocatedError the client name of an aliased field', async () => {
    const { delegateToSchema } = await import('@graphql-tools/delegate');
    const seen: Array<ReadonlyArray<string | number> | undefined> = [];
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
          partByNum(num: ID!): Part
        }
        type Part {
          num: ID!
          name: String
          retired: String
        }
      `,
      resolvers: {
        Query: {
          part: () => ({ num: 'p1', name: 'Name p1' }),
          partByNum: (_, { num }) => ({ num }),
        },
        Part: {
          retired: () => {
            throw new Error('No retirement data for p1');
          },
        },
      },
    });
    const catalogSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partByNum(num: ID!): Part
        }
        type Part {
          num: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { partByNum: (_, { num }) => ({ num, name: `Name ${num}` }) },
      },
    });
    const gateway = stitchSchemas({
      subschemas: [
        {
          schema: source,
          // An executor without `defer: true` leaves `@defer` on the gateway,
          // so the merged resolver loads the deferred field.
          executor: executorFromSchema(source),
          merge: {
            Part: {
              selectionSet: '{ num }',
              resolve: (originalResult, context, info, subschema, selectionSet) =>
                delegateToSchema({
                  schema: subschema,
                  operation: 'query',
                  fieldName: 'partByNum',
                  args: { num: originalResult.num },
                  selectionSet,
                  context,
                  info,
                  onLocatedError: error => {
                    seen.push(error.path);
                    return error;
                  },
                }),
            },
          },
        },
        {
          schema: catalogSchema,
          executor: executorFromSchema(catalogSchema),
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: gateway,
      document: parse('{ part { name ... @defer { num: retired } } }'),
    });
    for await (const _value of result as AsyncIterable<unknown>) {
      // Drain the deferred payloads so the merged resolver runs.
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.flat()).toContain('num');
    expect(seen.flat()).not.toContain('__stitch_alias_num');
  });
});
