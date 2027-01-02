import { setTimeout } from 'timers/promises';
import { inspect } from 'util';
import { parse, print, type GraphQLSchema } from 'graphql';
import _ from 'lodash';
import type { SubschemaConfig } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { stitchSchemas } from '../../src/index.js';
import { mergeIncrementalResults } from './helpers.js';

describe('requests for deferred fields of merged entities', () => {
  const parts = {
    p1: { id: 'p1', name: 'Bolt', maker: { id: 'm1' }, makers: [{ id: 'm1' }, { id: 'm2' }] },
    p2: { id: 'p2', name: 'Nut', maker: { id: 'm2' }, makers: [] },
  };
  const makers = {
    m1: { id: 'm1', title: 'Acme', top: { id: 'p2' } },
    m2: { id: 'm2', title: 'Globex', top: { id: 'p1' } },
  };
  const partsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        part: Part
        parts: [Part]
        partById(id: ID!): Part
        partsByIds(ids: [ID!]!): [Part]
      }
      type Part {
        id: ID!
        name: String
        maker: Maker
        makers: [Maker]
        brokenMaker: Maker
      }
      type Maker {
        id: ID!
      }
    `,
    resolvers: {
      Query: {
        part: () => parts.p1,
        parts: () => Object.values(parts),
        partById: (_root, { id }) => _.get(parts, id),
        partsByIds: (_root, { ids }) => _.at(parts, ids),
      },
      Part: {
        brokenMaker: () => {
          throw new Error('no maker');
        },
      },
    },
  });
  const makersSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        pricedPartById(id: ID!): Part
        pricedPartsByIds(ids: [ID!]!): [Part]
        makerById(id: ID!): Maker
        makersByIds(ids: [ID!]!): [Maker]
      }
      type Part {
        id: ID!
        price: Int
      }
      type Maker {
        id: ID!
        title: String
        top: Part
      }
    `,
    resolvers: {
      Query: {
        pricedPartById: (_root, { id }) => ({ id, price: 5 }),
        pricedPartsByIds: (_root, { ids }) => ids.map((id: string) => ({ id, price: 5 })),
        makerById: (_root, { id }) => _.get(makers, id),
        makersByIds: (_root, { ids }) => _.at(makers, ids),
      },
    },
  });

  async function execute(query: string, merging: string, executors: string) {
    const requests: string[] = [];
    const [partsMerging, makersMerging] = merging === 'mixed' ? ['single', 'batched'] : [merging];
    const subschema = (
      schema: GraphQLSchema,
      merging: string | undefined,
      fieldNames: Record<string, [single: string, batched: string]>,
    ): SubschemaConfig => {
      const executor = executorFromSchema(schema);
      return {
        schema,
        executor: request => {
          requests.push(print(request.document) + inspect(request.variables));
          if (requests.length > 50) {
            throw new Error('Too many requests');
          }
          return executors === 'sync'
            ? executor(request)
            : setTimeout(0).then(() => executor(request));
        },
        merge: _.mapValues(fieldNames, ([single, batched]) =>
          merging === 'single'
            ? { selectionSet: '{ id }', fieldName: single, args: ({ id }) => ({ id }) }
            : {
                selectionSet: '{ id }',
                fieldName: batched,
                key: ({ id }) => id,
                argsFromKeys: ids => ({ ids }),
              },
        ),
      };
    };
    const schema = stitchSchemas({
      subschemas: [
        subschema(partsSchema, partsMerging, { Part: ['partById', 'partsByIds'] }),
        subschema(makersSchema, makersMerging ?? partsMerging, {
          Part: ['pricedPartById', 'pricedPartsByIds'],
          Maker: ['makerById', 'makersByIds'],
        }),
      ],
    });
    const result = await normalizedExecutor({ schema, document: parse(query) });
    const values: ExecutionResult[] = [];
    if (isAsyncIterable(result)) {
      for await (const value of result) {
        values.push(value as ExecutionResult);
      }
    } else {
      values.push(result);
    }
    return { ...mergeIncrementalResults(values), requests };
  }

  describe.each(
    ['single', 'mixed', 'batched'].flatMap(merging =>
      ['sync', 'async'].map(executors => [merging, executors] as const),
    ),
  )('with %s merging and %s executors', (merging, executors) => {
    it.each([
      // [query, requests with single merging, with mixed merging, with batched merging]
      ['{ part { id ... @defer { maker { title } } } }', 3, 3, 3],
      ['{ part { id ... @defer { maker { id ... @defer { title } } } } }', 3, 3, 3],
      ['{ part { id ... @defer { maker { title } name } } }', 4, 4, 4],
      ['{ part { id ... @defer { name maker { title } } } }', 4, 4, 4],
      ['{ part { id ... @defer { maker { title } price name } } }', 5, 5, 5],
      ['{ part { id ... @defer { other: maker { title } maker { id } } } }', 4, 4, 4],
      ['{ part { id ... @defer { maker { title } ... @defer { name } } } }', 4, 4, 4],
      [
        '{ part { id ... @defer { maker { id ... @defer { top { id ... @defer { name } } } } } } }',
        4,
        4,
        4,
      ],
      ['{ part { id ... @defer { maker { top { maker { title } } } } } }', 5, 5, 5],
      ['{ part { id ... @defer { makers { title } } } }', 4, 3, 3],
      ['{ part { id ... @defer { makers { id ... @defer { title } } name } } }', 5, 4, 4],
      ['{ parts { id maker { id ... @defer { title } } } }', 3, 2, 2],
      ['{ part { id ... @defer { name } } }', 2, 2, 2],
    ])('requests each field of %s once', async (query, single, mixed, batched) => {
      const { requests, ...result } = await execute(query, merging, executors);
      const expected = await execute(query.replaceAll('@defer', ''), merging, executors);
      expect(result).toEqual({ data: expected.data });
      expect(new Set(requests).size).toBe(requests.length);
      expect(requests).toHaveLength({ single, mixed, batched }[merging]!);
    });

    it('reports the error of a deferred entity once and loads the other fields', async () => {
      const { data, errors, requests } = await execute(
        '{ part { id ... @defer { brokenMaker { title } name } } }',
        merging,
        executors,
      );
      expect(data).toEqual({ part: { id: 'p1', brokenMaker: null, name: 'Bolt' } });
      expect(errors?.map(({ message, path }) => ({ message, path }))).toEqual([
        { message: 'no maker', path: ['part', 'brokenMaker'] },
      ]);
      expect(requests).toHaveLength(3);
    });
  });

  it.each([
    ['single', 'sync', 7],
    ['single', 'async', 7],
    ['mixed', 'sync', 6],
    ['mixed', 'async', 7],
    ['batched', 'sync', 4],
    ['batched', 'async', 4],
  ])(
    'requests each field of a deferred list item once with %s merging and %s executors',
    async (merging, executors, count) => {
      const query = '{ parts { id ... @defer { maker { title } name } } }';
      const { data, errors, requests } = await execute(query, merging, executors);
      expect(errors).toBeUndefined();
      expect(data).toEqual({
        parts: [
          { id: 'p1', name: 'Bolt', maker: { title: 'Acme' } },
          { id: 'p2', name: 'Nut', maker: { title: 'Globex' } },
        ],
      });
      expect(new Set(requests).size).toBe(requests.length);
      expect(requests).toHaveLength(count);
    },
  );

  it.each(['single', 'mixed', 'batched'])(
    'resolves an alias of a field that is still loading with %s merging',
    async merging => {
      const { data, errors, requests } = await execute(
        '{ part { id price ... @defer { maker { id ... @defer { title } } other: maker { id } name } } }',
        merging,
        'async',
      );
      expect(errors).toBeUndefined();
      expect(data).toEqual({
        part: {
          id: 'p1',
          price: 5,
          name: 'Bolt',
          maker: { id: 'm1', title: 'Acme' },
          other: { id: 'm1' },
        },
      });
      expect(requests).toHaveLength(6);
    },
  );

  it.each(['sync', 'async'])('streams a list in @defer with %s executors', async executors => {
    const { data, errors, requests } = await execute(
      '{ part { id ... @defer { makers @stream(initialCount: 1) { title } } } }',
      'single',
      executors,
    );
    expect(errors).toBeUndefined();
    expect(data).toEqual({
      part: { id: 'p1', makers: [{ title: 'Acme' }, { title: 'Globex' }] },
    });
    expect(requests).toHaveLength(4);
  });
});
