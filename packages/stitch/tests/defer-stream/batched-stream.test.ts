import { parse, print } from 'graphql';
import _ from 'lodash';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/index.js';
import { collectIncremental, mergeIncrementalResults } from './helpers.js';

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
          partsByIds: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ ...part, id })),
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
