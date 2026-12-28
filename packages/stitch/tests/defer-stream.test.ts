import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { parse, print } from 'graphql';
import _ from 'lodash';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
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

  describe('batched entity merge', () => {
    const makers = [
      { id: 'm1', title: 'm1-title', tags: ['a', 'b', 'c'] },
      { id: 'm2', title: 'm2-title', tags: ['d', 'e'] },
      { id: 'm3', title: 'm3-title', tags: ['f'] },
    ];
    const part = {
      id: '1',
      name: 'alpha',
      makers: makers.map(({ id }) => ({ id })),
    };

    function batchedMerge(fieldName: string) {
      return {
        selectionSet: '{ id }',
        fieldName,
        key: ({ id }: { id: string }) => id,
        argsFromKeys: (ids: readonly string[]) => ({ ids }),
      };
    }

    function argsMerge(fieldName: string) {
      return {
        selectionSet: '{ id }',
        fieldName,
        args: ({ id }: { id: string }) => ({ id }),
      };
    }

    function buildGateway(mode: 'batch' | 'args', deferB = false) {
      const requestsA: string[] = [];
      const requestsB: string[] = [];
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            part: Part
            partsByIds(ids: [ID!]!): [Part]
            partById(id: ID!): Part
          }
          type Mutation {
            touch: Part
          }
          type Part {
            id: ID!
            name: String
            makers: [Maker]
          }
          type Maker {
            id: ID!
          }
        `,
        resolvers: {
          Query: {
            part: () => part,
            partsByIds: (_: unknown, { ids }: { ids: string[] }) =>
              ids.map(id => ({ ...part, id })),
            partById: (_: unknown, { id }: { id: string }) => ({ ...part, id }),
          },
          Mutation: {
            touch: () => part,
          },
        },
      });
      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            makersB(ids: [ID!]!): [Maker]
            makerB(id: ID!): Maker
          }
          type Maker {
            id: ID!
            title: String
            tags: [String]
          }
        `,
        resolvers: {
          Query: {
            makersB: (_: unknown, { ids }: { ids: string[] }) =>
              ids.map(id => makers.find(maker => maker.id === id)),
            makerB: (_: unknown, { id }: { id: string }) => makers.find(maker => maker.id === id),
          },
        },
      });
      const gateway = stitchSchemas({
        subschemas: [
          {
            schema: schemaA,
            merge: {
              Part: mode === 'batch' ? batchedMerge('partsByIds') : argsMerge('partById'),
            },
            executor: request => {
              requestsA.push(print(request.document));
              return executorFromSchema(schemaA)(request);
            },
          },
          {
            schema: schemaB,
            defer: deferB,
            merge: {
              Maker: mode === 'batch' ? batchedMerge('makersB') : argsMerge('makerB'),
            },
            executor: request => {
              requestsB.push(print(request.document));
              return executorFromSchema(schemaB)(request);
            },
          },
        ],
      });
      return { gateway, requestsA, requestsB };
    }

    async function run(gateway: ReturnType<typeof stitchSchemas>, query: string) {
      const result = await normalizedExecutor({
        schema: gateway,
        document: parse(query),
      });
      return collectIncremental(result);
    }

    it('streams a merged list field and matches the result without @stream', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { id name makers @stream(initialCount: 1) { title } } }',
      );
      expect(streamed.values[0]).toMatchObject({
        data: { part: { id: '1', name: 'alpha', makers: [{ title: 'm1-title' }] } },
        hasNext: true,
      });
      expect(streamed.values.length).toBeGreaterThan(1);
      expect(mergeIncrementalResults(streamed.values)).toEqual({
        data: {
          part: {
            id: '1',
            name: 'alpha',
            makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
          },
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
      const plain = await normalizedExecutor({
        schema: gateway,
        document: parse('{ part { id name makers { title } } }'),
      });
      expect(plain).toEqual({
        data: {
          part: {
            id: '1',
            name: 'alpha',
            makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
          },
        },
      });
    });

    it('keeps args-merge @stream working', async () => {
      const { gateway, requestsB } = buildGateway('args');
      const streamed = await run(
        gateway,
        '{ part { id makers @stream(initialCount: 1, label: "makers") { title } } }',
      );
      expect(
        streamed.values.some(value => value.incremental?.some(item => item.label === 'makers')),
      ).toBe(true);
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.length).toBeGreaterThan(0);
    });

    it('streams nested lists on a merged entity', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { makers @stream(initialCount: 1) { title tags @stream(initialCount: 1) } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          makers: [
            { title: 'm1-title', tags: ['a', 'b', 'c'] },
            { title: 'm2-title', tags: ['d', 'e'] },
            { title: 'm3-title', tags: ['f'] },
          ],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list inside @defer', async () => {
      const { gateway, requestsA } = buildGateway('batch');
      const streamed = await run(
        gateway,
        '{ part { id ... @defer { makers @stream(initialCount: 1) { title } } } }',
      );
      expect(streamed.values[0]).toMatchObject({
        data: { part: { id: '1' } },
        hasNext: true,
      });
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsA.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list from a mutation payload', async () => {
      const { gateway, requestsB } = buildGateway('batch');
      const streamed = await run(
        gateway,
        'mutation { touch { id makers @stream(initialCount: 1) { title } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        touch: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/@stream/);
    });

    it('streams a merged list when the subschema forwards @defer', async () => {
      const { gateway, requestsB } = buildGateway('batch', true);
      const streamed = await run(
        gateway,
        '{ part { id makers @stream(initialCount: 1) { title } } }',
      );
      expect(mergeIncrementalResults(streamed.values).data).toEqual({
        part: {
          id: '1',
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      });
      expect(requestsB.join('\n')).not.toMatch(/makersB\([^)]*\) @stream/);
    });
  });
});
