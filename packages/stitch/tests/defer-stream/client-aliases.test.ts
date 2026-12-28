import { inspect } from 'util';
import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { stitchSchemas } from '../../src/index.js';
import { mergeIncrementalResults } from './helpers.js';

describe('Aliases that take the name of a merge key', () => {
  const parts = [{ num: 'p1' }, { num: 'p2' }];
  const store = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        part: Part
        parts: [Part!]!
      }
      type Subscription {
        partTouched: Part
      }
      type Part {
        num: ID!
        label: String
      }
    `,
    resolvers: {
      Query: { part: () => parts[0], parts: () => parts },
      Subscription: {
        partTouched: {
          async *subscribe() {
            yield* parts.map(partTouched => ({ partTouched }));
          },
        },
      },
      Part: { label: ({ num }) => `Label ${num}` },
    },
  });
  const catalog = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        partByNum(num: ID!): Part
        partsByNum(nums: [ID!]!): [Part]!
      }
      type Part {
        num: ID!
        name: String
        cost: String
      }
    `,
    resolvers: {
      Query: {
        partByNum: (_, { num }) => ({ num }),
        partsByNum: (_, { nums }) => nums.map((num: string) => ({ num })),
      },
      Part: { name: ({ num }) => `Name ${num}`, cost: ({ num }) => `Cost ${num}` },
    },
  });

  describe.each([
    ['one by one', { fieldName: 'partByNum', args: ({ num }: any) => ({ num }) }],
    [
      'in batches',
      {
        fieldName: 'partsByNum',
        key: ({ num }: any) => num,
        argsFromKeys: (nums: readonly string[]) => ({ nums }),
      },
    ],
  ])('merged %s', (_, merge) => {
    const schema = stitchSchemas({
      subschemas: [
        store,
        { schema: catalog, merge: { Part: { selectionSet: '{ num }', ...merge } } },
      ],
    });
    async function run(query: string) {
      const result = await normalizedExecutor({ schema, document: parse(query) });
      if (!isAsyncIterable(result)) {
        throw new Error(`Expected several results, got ${inspect(result)}`);
      }
      const values: ExecutionResult[] = [];
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
      return values;
    }

    it('returns the client field in subscriptions', async () => {
      expect(await run('subscription { partTouched { num: label name } }')).toEqual([
        { data: { partTouched: { num: 'Label p1', name: 'Name p1' } } },
        { data: { partTouched: { num: 'Label p2', name: 'Name p2' } } },
      ]);
    });

    it('returns the client field next to deferred fields', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { num: label name ... @defer { cost } } }')),
      ).toEqual({ data: { part: { num: 'Label p1', name: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns a deferred alias beside a selected field', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { label ... @defer { num: name cost } } }')),
      ).toEqual({ data: { part: { label: 'Label p1', num: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns a deferred field when the client does not select the key', async () => {
      expect(mergeIncrementalResults(await run('{ part { label ... @defer { name } } }'))).toEqual({
        data: { part: { label: 'Label p1', name: 'Name p1' } },
      });
    });

    it('returns the client field when everything under the field is deferred', async () => {
      expect(
        mergeIncrementalResults(await run('{ part { ... @defer { num: name cost } } }')),
      ).toEqual({ data: { part: { num: 'Name p1', cost: 'Cost p1' } } });
    });

    it('returns the client field of streamed items', async () => {
      expect(
        mergeIncrementalResults(
          await run('{ parts @stream(initialCount: 1) { num: label name } }'),
        ),
      ).toEqual({
        data: {
          parts: [
            { num: 'Label p1', name: 'Name p1' },
            { num: 'Label p2', name: 'Name p2' },
          ],
        },
      });
    });

    // Operations that run without a context share their loaders.
    it('returns the client field when an earlier operation stored it elsewhere', async () => {
      const part = { num: 'Name p1', cost: 'Cost p1' };
      const selection = 'part { num: name ... @defer { cost } }';
      expect(mergeIncrementalResults(await run(`{ ${selection} }`))).toEqual({ data: { part } });
      expect(
        mergeIncrementalResults(await run(`{ first: part { num: label } ${selection} }`)),
      ).toEqual({ data: { first: { num: 'Label p1' }, part } });
    });

    it('returns a deferred alias that matches the key in a subscription', async () => {
      expect(await run('subscription { partTouched { name ... @defer { num: label } } }')).toEqual([
        { data: { partTouched: { name: 'Name p1' } }, hasNext: true },
        { incremental: [{ data: { num: 'Label p1' }, path: ['partTouched'] }], hasNext: false },
        { data: { partTouched: { name: 'Name p2' } }, hasNext: true },
        { incremental: [{ data: { num: 'Label p2' }, path: ['partTouched'] }], hasNext: false },
      ]);
    });
  });

  it('keeps a subscription error when the executor omits the field', async () => {
    const base = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
        }
      `,
      resolvers: {
        Query: { part: () => parts[0] },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: parts[0] };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(base);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: base,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: { partTouched: { num: touched.num } },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('subscription { partTouched { num label name } }'),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values).toHaveLength(1);
    expect(values[0]?.data).toEqual({ partTouched: { num: 'p1', label: null, name: 'Name p1' } });
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['partTouched', 'label'] }],
    );
  });

  it('does not reuse a subscription error for the same field on another object', async () => {
    const relatedStore = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partTouched: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
          related: Part
        }
      `,
      resolvers: {
        Query: { partTouched: () => ({ num: 'p1', related: { num: 'p2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { num: 'p1', related: { num: 'p2' } } };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(relatedStore);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: relatedStore,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string; related?: { num: string } } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: {
                    partTouched: { num: touched.num, related: touched.related },
                  },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        'subscription { partTouched { num label name related { num ... @defer { label } } } }',
      ),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['partTouched', 'label'] }],
    );
    expect(mergeIncrementalResults(values).data).toEqual({
      partTouched: {
        num: 'p1',
        label: null,
        name: 'Name p1',
        related: { num: 'p2', label: 'Label p2' },
      },
    });
  });

  it('keeps an omitted-field error below an aliased subscription root', async () => {
    const relatedStore = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partTouched: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          num: ID!
          label: String
          related: Part
        }
      `,
      resolvers: {
        Query: { partTouched: () => ({ num: 'p1', related: { num: 'p2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { num: 'p1', related: { num: 'p2' } } };
            },
          },
        },
        Part: { label: ({ num }) => `Label ${num}` },
      },
    });
    const executor = createDefaultExecutor(relatedStore);
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: relatedStore,
          executor: async request => {
            const result = await executor(request);
            if (!isAsyncIterable(result)) {
              return result;
            }
            return (async function* () {
              for await (const payload of result) {
                const touched = (payload as ExecutionResult).data?.partTouched as
                  { num: string; related?: { num: string } } | undefined;
                if (touched == null) {
                  yield payload;
                  continue;
                }
                yield {
                  data: {
                    partTouched: { num: touched.num, related: touched.related },
                  },
                  errors: [{ message: 'label failed', path: ['partTouched', 'label'] }],
                } as unknown as ExecutionResult;
              }
            })();
          },
        },
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ num }',
              fieldName: 'partByNum',
              args: ({ num }: { num: string }) => ({ num }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        'subscription { event: partTouched { num label name related { num ... @defer { label } } } }',
      ),
    });
    if (!isAsyncIterable(result)) {
      throw new Error(`Expected several results, got ${inspect(result)}`);
    }
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value as ExecutionResult);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'label failed', path: ['event', 'label'] }],
    );
    expect(mergeIncrementalResults(values).data).toEqual({
      event: {
        num: 'p1',
        label: null,
        name: 'Name p1',
        related: { num: 'p2', label: 'Label p2' },
      },
    });
  });
});

describe('Deferred selections that depend on fragments', () => {
  it('loads a deferred field when a key is selected only under another type', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          search: Node
        }
        interface Node {
          id: ID!
        }
        type Store implements Node {
          id: ID!
          title: String
        }
        type Part implements Node {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { search: () => ({ __typename: 'Part', id: 'p1', name: 'Name p1' }) },
        Node: { __resolveType: (value: { __typename: string }) => value.__typename },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          cost: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, cost: `Cost ${id}` }) },
      },
    });
    const schema = stitchSchemas({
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
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ search { ... on Store { ... on Node { id } } ... on Part { ... @defer { cost } } } }',
      ),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({ data: { search: { cost: 'Cost p1' } } });
  });

  it('passes the field path to a custom merged resolver for a deferred field', async () => {
    const paths: Array<Array<string | number>> = [];
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          id: ID!
          name: String
        }
      `,
      resolvers: { Query: { part: () => ({ id: '1', name: 'Name 1' }) } },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          other: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, other: `Other ${id}` }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ id }',
              fieldName: 'partById',
              args: ({ id }) => ({ id }),
              resolve: (originalResult, _context, info) => {
                const path: Array<string | number> = [];
                for (let node = info.path; node; node = node.prev) {
                  path.unshift(node.key);
                }
                paths.push(path);
                return { id: originalResult.id, other: path.join('.') };
              },
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ part { id ... @defer { other } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(paths).toContainEqual(['part', 'other']);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { part: { id: '1', other: 'part.other' } },
    });
  });

  it('keeps the object path when a self-referencing field is merged', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Subscription {
          partTouched: Part
        }
        type Part {
          id: ID!
          related: Part
        }
      `,
      resolvers: {
        Query: { part: () => ({ id: '1', related: { id: '2' } }) },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield { partTouched: { id: '1', related: { id: '2' } } };
            },
          },
        },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          other: String
        }
      `,
      resolvers: {
        Query: {
          partById: () => {
            throw new Error('other failed');
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: {
              selectionSet: '{ id }',
              fieldName: 'partById',
              args: ({ id }) => ({ id }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('subscription { partTouched { related { other } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(values[0]?.errors?.map(error => ({ message: error.message, path: error.path }))).toEqual(
      [{ message: 'other failed', path: ['partTouched', 'related', 'other'] }],
    );
  });

  it('keeps a fragment spread under each enclosing type condition', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          search: Node
        }
        interface Node {
          id: ID!
        }
        type Store implements Node {
          id: ID!
          title: String
        }
        type Part implements Node {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: { search: () => ({ __typename: 'Part', id: 'p1', name: 'Name p1' }) },
        Node: { __resolveType: (value: { __typename: string }) => value.__typename },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partById(id: ID!): Part
        }
        type Part {
          id: ID!
          cost: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, cost: `Cost ${id}` }) },
      },
    });
    const schema = stitchSchemas({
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
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ search { ... on Store { ...F } ... on Part { ...F ... @defer { cost } } } } fragment F on Node { id }',
      ),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: { search: { id: 'p1', cost: 'Cost p1' } },
    });
  });

  it('returns a gateway-local alias that matches the key under @defer', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          id: ID!
          label: String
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
          name: String
        }
      `,
      resolvers: {
        Query: { partById: (_, { id }) => ({ id, name: 'Name 1' }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        store,
        {
          schema: catalog,
          merge: {
            Part: { selectionSet: '{ id }', fieldName: 'partById', args: ({ id }) => ({ id }) },
          },
        },
      ],
      resolvers: { Part: { label: () => 'Label 1' } },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ part { name ... @defer { id: label } } }'),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values)).toEqual({
      data: { part: { name: 'Name 1', id: 'Label 1' } },
    });
  });

  it('prepares deferred fields again when the same operation gets another fragment table', async () => {
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          extra: String
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: '1' }) },
        Book: { extra: () => 'Extra' },
      },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: books, defer: true }] });
    const first = parse('{ book { ...F } } fragment F on Book { id }');
    const second = parse('{ book { ...F } } fragment F on Book { id ... @defer { extra } }');
    const operation = first.definitions.find(
      definition => definition.kind === 'OperationDefinition',
    )!;
    async function valuesOf(document: typeof first) {
      const result = await normalizedExecutor({ schema, document });
      if (!isAsyncIterable(result)) {
        return [result as ExecutionResult];
      }
      const values: ExecutionResult[] = [];
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
      return values;
    }
    expect(await valuesOf(first)).toEqual([{ data: { book: { id: '1' } } }]);
    expect(
      mergeIncrementalResults(
        await valuesOf({
          ...second,
          definitions: [
            operation,
            ...second.definitions.filter(definition => definition.kind !== 'OperationDefinition'),
          ],
        }),
      ),
    ).toEqual({ data: { book: { id: '1', extra: 'Extra' } } });
  });

  it('keeps a client alias apart from the key when the same operation gets another fragment table', async () => {
    const store = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
        }
        type Part {
          num: ID!
          label: String
        }
      `,
      resolvers: {
        Query: { part: () => ({ num: 'p1' }) },
        Part: { label: ({ num }) => `Label ${num}` },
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
    const first = parse('{ part { ... @defer { ...F } } } fragment F on Part { name }');
    const second = parse('{ part { ... @defer { ...F } } } fragment F on Part { num: label }');
    const operation = first.definitions.find(
      definition => definition.kind === 'OperationDefinition',
    )!;
    async function valuesOf(document: typeof first) {
      const result = await normalizedExecutor({ schema, document });
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      return values;
    }
    await valuesOf(first);
    expect(
      mergeIncrementalResults(
        await valuesOf({
          ...second,
          definitions: [
            operation,
            ...second.definitions.filter(definition => definition.kind !== 'OperationDefinition'),
          ],
        }),
      ),
    ).toEqual({ data: { part: { num: 'Label p1' } } });
  });

  it('expands repeated sibling fragment spreads once', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              part: Part
            }
            type Part {
              id: ID!
              name: String
            }
          `,
          resolvers: { Query: { part: () => ({ id: '1', name: 'n' }) } },
        }),
      ],
    });
    const fragments = ['fragment F0 on Part { id }'];
    for (let i = 1; i <= 22; i++) {
      fragments.push(`fragment F${i} on Part { ...F${i - 1} ...F${i - 1} }`);
    }
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(`{ part { ...F22 ... @defer { name } } } ${fragments.join('\n')}`),
    });
    const values: ExecutionResult[] = [];
    for await (const value of result as AsyncIterable<ExecutionResult>) {
      values.push(value);
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(mergeIncrementalResults(values)).toEqual({ data: { part: { id: '1', name: 'n' } } });
  });

  it('stops a cyclic fragment walk under defer', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              part: Part
            }
            type Part {
              id: ID!
              name: String
            }
          `,
          resolvers: { Query: { part: () => ({ id: '1', name: 'n' }) } },
        }),
      ],
    });
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ part { ...A ... @defer { name } } } fragment A on Part { ...B id } fragment B on Part { ...A }',
      ),
    });
    expect(Date.now() - started).toBeLessThan(1500);
    const values: ExecutionResult[] = [];
    if (isAsyncIterable(result)) {
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
    } else {
      values.push(result as ExecutionResult);
    }
    expect(JSON.stringify(values)).not.toContain('Maximum call stack size exceeded');
    expect(mergeIncrementalResults(values).data).toEqual({ part: { id: '1', name: 'n' } });
  });

  it('expands alternating fragment spreads once under defer', async () => {
    const schema = stitchSchemas({
      subschemas: [
        makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              node: Node
            }
            interface Node {
              id: ID!
            }
            type Part implements Node {
              id: ID!
              name: String
            }
          `,
          resolvers: {
            Query: { node: () => ({ __typename: 'Part', id: '1', name: 'n' }) },
            Node: { __resolveType: () => 'Part' },
          },
        }),
      ],
    });
    const fragments = ['fragment F0 on Node { id }'];
    for (let i = 1; i <= 16; i++) {
      const on = i % 2 === 0 ? 'Node' : 'Part';
      fragments.push(`fragment F${i} on ${on} { ...F${i - 1} ...F${i - 1} }`);
    }
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(`{ node { ...F16 ... @defer { id } } } ${fragments.join('\n')}`),
    });
    const values: ExecutionResult[] = [];
    if (isAsyncIterable(result)) {
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
    } else {
      values.push(result as ExecutionResult);
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(mergeIncrementalResults(values)).toEqual({ data: { node: { id: '1' } } });
  });
});
