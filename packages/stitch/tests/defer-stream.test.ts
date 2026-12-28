import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { parse } from 'graphql';
import _ from 'lodash';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { asArray, isAsyncIterable, mergeDeep, type ExecutionResult } from '@graphql-tools/utils';
import { stitchSchemas } from '../src/index.js';

function mergeIncrementalResults(values: ExecutionResult[]) {
  const result: ExecutionResult = {};
  for (const value of values) {
    if (value.data) {
      if (!result.data) {
        result.data = value.data;
      } else {
        result.data = mergeDeep([result.data, value.data]);
      }
    }
    if (value.errors) {
      result.errors = result.errors || [];
      result.errors = [...result.errors, ...value.errors];
    }
    if (value.incremental) {
      for (const incremental of value.incremental) {
        if (incremental.path) {
          result.data = result.data || {};
          if (incremental.items != null) {
            // Preserve null list elements and place each at path index + offset.
            const items = asArray(incremental.items);
            const path = incremental.path;
            const last = path[path.length - 1];
            if (typeof last === 'number') {
              const parentPath = path.slice(0, -1);
              items.forEach((item, offset) => {
                _.set(result.data, [...parentPath, last + offset], item);
              });
            } else if (!path.length) {
              result.data = mergeDeep([result.data, items]);
            } else {
              _.set(result.data, path, items);
            }
          } else if (incremental.data != null) {
            if (!incremental.path.length) {
              result.data = mergeDeep([result.data, incremental.data]);
            } else {
              const existingData = _.get(result.data, incremental.path);
              if (!existingData) {
                _.set(result.data, incremental.path, incremental.data);
              } else {
                _.set(result.data, incremental.path, mergeDeep([existingData, incremental.data]));
              }
            }
          }
        }
        if (incremental.errors) {
          result.errors = result.errors || [];
          result.errors = [...result.errors, ...incremental.errors];
        }
      }
    }
  }
  return result;
}

function createHoldGate() {
  const { promise: hold, resolve } = Promise.withResolvers<void>();
  return { hold, release: () => resolve() };
}

/** Collect incremental results; call `afterFirst` once the initial payload arrives. */
async function collectIncremental(
  result: unknown,
  afterFirst?: () => void,
): Promise<{ values: ExecutionResult[] }> {
  const values: ExecutionResult[] = [];
  const releaseOnce = (() => {
    let released = false;
    return () => {
      if (!released) {
        released = true;
        afterFirst?.();
      }
    };
  })();
  if (!isAsyncIterable(result)) {
    values.push(result as ExecutionResult);
    releaseOnce();
    return { values };
  }
  try {
    for await (const value of result) {
      if ((value as ExecutionResult).incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if ((value as ExecutionResult).errors) {
        throw new Error(`Unexpected error: ${(value as ExecutionResult).errors}`);
      }
      values.push(value as ExecutionResult);
      releaseOnce();
    }
  } finally {
    releaseOnce();
  }
  return { values };
}

describe('Defer/Stream within stitching', () => {
  describe('single proxied schema', () => {
    // Mutable hold so each test can install a fresh gate the resolvers await.
    const slowHold = { current: Promise.resolve() };
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Something {
          fastField: String!
          slowField: String
        }
        type Query {
          fastField: String!
          slowField: String
          something: Something
          list: [String]
        }
      `,
      resolvers: {
        Query: {
          fastField: () => 'I am speed',
          slowField: async () => {
            await slowHold.current;
            return 'I am slow';
          },
          something: () => ({}),
          list: async function* () {
            yield 'a';
            await setTimeout(50);
            yield 'b';
            await setTimeout(50);
            yield 'c';
          },
        },
        Something: {
          fastField: () => 'I am speed',
          slowField: async () => {
            await slowHold.current;
            return 'I am slow';
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({ subschemas: [schema] });

    it('defers root fields without waiting for the slow field', async () => {
      const gate = createHoldGate();
      slowHold.current = gate.hold;
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            fastField
            ... @defer {
              slowField
            }
          }
        `),
      });
      const { values } = await collectIncremental(result, gate.release);
      expect(values[0]).toMatchObject({
        data: { fastField: 'I am speed' },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          fastField: 'I am speed',
          slowField: 'I am slow',
        },
      });
    });

    it('defers nested proxied fields without waiting for the slow field', async () => {
      // Regression for https://github.com/graphql-hive/gateway/discussions/845
      const gate = createHoldGate();
      slowHold.current = gate.hold;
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
      const { values } = await collectIncremental(result, gate.release);
      expect(values[0]).toMatchObject({
        data: { something: { fastField: 'I am speed' } },
        hasNext: true,
      });
      expect(values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          something: {
            fastField: 'I am speed',
            slowField: 'I am slow',
          },
        },
      });
    });

    it('streams list fields', async () => {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            list @stream(initialCount: 1)
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { list: ['a'] },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: { list: ['a', 'b', 'c'] },
      });
    });

    it('streams nested proxied list fields (graphql-tools#1941)', async () => {
      // Gateway-owned: nested @stream is stripped from the subgraph request so
      // the full list resolves in one shot and graphql-js streams locally.
      const nestedSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            test: [String]
          }
          type Query {
            object: Object
          }
        `,
        resolvers: {
          Object: {
            test: () => ['test1', 'test2'],
          },
          Query: {
            object: () => ({}),
          },
        },
      });
      const nestedGateway = stitchSchemas({ subschemas: [nestedSchema] });
      const result = await normalizedExecutor({
        schema: nestedGateway,
        document: parse(/* GraphQL */ `
          query {
            object {
              test @stream(initialCount: 1)
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { test: ['test1'] } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: { object: { test: ['test1', 'test2'] } },
      });
    });
  });

  describe('merged deferred patches from multiple subschemas', () => {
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
          object: async (_: unknown, { id }: { id: string }) => {
            await setTimeout(80);
            return { id, field1: 'field1' };
          },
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
            await setTimeout(160);
            return { id, field2: 'field2' };
          },
        },
      },
    });

    const gatewaySchema = stitchSchemas({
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

    it('merges deferred fields from multiple subschemas', async () => {
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              id
              ... @defer {
                field1
                field2
              }
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { id: '1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          object: {
            id: '1',
            field1: 'field1',
            field2: 'field2',
          },
        },
      });
    });

    it('merges nested deferred fields from multiple subschemas independently', async () => {
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            field: Subtype
          }
          type Subtype {
            id: ID!
            subfield1: String
          }
          type Query {
            object: Object
            field(id: ID!): Subtype
          }
        `,
        resolvers: {
          Query: {
            object: () => ({ field: { id: '1' } }),
            field: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(80);
              return { id, subfield1: 'subfield1' };
            },
          },
        },
      });

      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Object {
            field: Subtype
          }
          type Subtype {
            id: ID!
            subfield2: String
          }
          type Query {
            object: Object
            field(id: ID!): Subtype
          }
        `,
        resolvers: {
          Query: {
            object: () => ({ field: { id: '1' } }),
            field: async (_: unknown, { id }: { id: string }) => {
              await setTimeout(160);
              return { id, subfield2: 'subfield2' };
            },
          },
        },
      });

      const stitched = stitchSchemas({
        subschemas: [
          {
            schema: schemaA,
            merge: {
              Subtype: {
                selectionSet: '{ id }',
                fieldName: 'field',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            schema: schemaB,
            merge: {
              Subtype: {
                selectionSet: '{ id }',
                fieldName: 'field',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
      });

      // Keep the merge key (`id`) outside @defer so the parent object can be
      // established; deferred selections from each subschema then resolve as
      // independent incremental patches across stitched schemas.
      const result = await normalizedExecutor({
        schema: stitched,
        document: parse(/* GraphQL */ `
          query {
            object {
              field {
                id
                ... @defer {
                  subfield1
                }
                ... @defer {
                  subfield2
                }
              }
            }
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { field: { id: '1' } } },
        hasNext: true,
      });
      expect(values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(values)).toEqual({
        data: {
          object: {
            field: {
              id: '1',
              subfield1: 'subfield1',
              subfield2: 'subfield2',
            },
          },
        },
      });
    });
  });

  describe('errors in deferred patches', () => {
    it('surfaces resolver errors on deferred fields', async () => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Something {
            fastField: String!
            boom: String
          }
          type Query {
            something: Something
          }
        `,
        resolvers: {
          Query: {
            something: () => ({}),
          },
          Something: {
            fastField: () => 'ok',
            boom: async () => {
              await setTimeout(50);
              throw new Error('deferred boom');
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({ subschemas: [schema] });
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            something {
              fastField
              ... @defer {
                boom
              }
            }
          }
        `),
      });
      expect(isAsyncIterable(result)).toBe(true);
      const values: ExecutionResult[] = [];
      for await (const value of result as AsyncIterable<ExecutionResult>) {
        values.push(value);
      }
      expect(values[0]).toMatchObject({
        data: { something: { fastField: 'ok' } },
        hasNext: true,
      });
      const merged = mergeIncrementalResults(values);
      expect(merged.errors?.some(e => e.message.includes('deferred boom'))).toBe(true);
    });
  });

  describe('deferred fragment spreads', () => {
    it('keeps key dependencies when a deferred named fragment is omitted', async () => {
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
            object: () => ({ id: '1', field1: 'f1' }),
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
            object: async () => {
              await setTimeout(80);
              return { id: '1', field2: 'f2' };
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({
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
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(/* GraphQL */ `
          query {
            object(id: "1") {
              field1
              ...DeferredFields @defer
            }
          }
          fragment DeferredFields on Object {
            id
            field2
          }
        `),
      });
      const { values } = await collectIncremental(result);
      expect(values[0]).toMatchObject({
        data: { object: { field1: 'f1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(values).data).toMatchObject({
        object: { field1: 'f1', field2: 'f2' },
      });
    });
  });

  describe('cancellation', () => {
    it('stops waiting for deferred fields when the operation is aborted', async () => {
      let slowStarted = false;
      let slowFinished = false;
      const gate = createHoldGate();
      const controller = new AbortController();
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
            // Do not observe controller.signal — abort must propagate via gateway.
            slowField: async () => {
              slowStarted = true;
              await gate.hold;
              slowFinished = true;
              return 'slow';
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({ subschemas: [schema] });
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
          signal: controller.signal,
        });
        expect(isAsyncIterable(result)).toBe(true);
        const iterator = (result as AsyncIterable<ExecutionResult>)[Symbol.asyncIterator]();
        try {
          const first = await iterator.next();
          expect(first.value).toMatchObject({
            data: { something: { fastField: 'fast' } },
            hasNext: true,
          });
          while (!slowStarted) {
            await setTimeout(0);
          }
          expect(slowFinished).toBe(false);
          const pendingNext = iterator.next();
          controller.abort();
          // Abort settles the pending read (resolve or reject) without releasing the gate.
          await Promise.allSettled([pendingNext]);
          expect(slowFinished).toBe(false);
        } finally {
          await iterator.return?.();
        }
      } finally {
        gate.release();
      }
    });
  });
});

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
  });
});
