import { inspect } from 'util';
import { GraphQLSchema, parse, print } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import type { ExecutionResult } from '@graphql-tools/utils';
import { useDeferStream } from '@graphql-yoga/plugin-defer-stream';
import { AsyncDisposableStack } from '@whatwg-node/disposablestack';
import { getStitchedSchemaFromSupergraphSdl } from '../../src/supergraph';
import { getStitchedSchemaFromLocalSchemas } from '../getStitchedSchemaFromLocalSchemas';
import { assertAsyncIterable, composeLocalSchemasWithApollo } from '../helpers';
import { mergeIncrementalResults } from './helpers';

describe('Defer/Stream with entity merges', () => {
  it('streams a list whose item fields come from another subgraph', async () => {
    const parts = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            part: Part
          }
          type Part @key(fields: "id") {
            id: ID!
            makers: [Maker]
          }
          type Maker @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Query: {
            part: () => ({ id: '1', makers: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] }),
          },
          Part: {
            __resolveReference: (part: { id: string }) => ({
              id: part.id,
              makers: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }],
            }),
          },
          Maker: {
            __resolveReference: (maker: { id: string }) => maker,
          },
        },
      },
    ]);
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Maker @key(fields: "id") {
            id: ID!
            title: String
          }
        `),
        resolvers: {
          Maker: {
            __resolveReference: (maker: { id: string }) => ({
              id: maker.id,
              title: `${maker.id}-title`,
            }),
          },
        },
      },
    ]);
    const requests: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { parts, catalog },
      onSubgraphExecute(subgraph, request) {
        requests.push(`${subgraph} ${print(request.document)}`);
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          part {
            makers @stream(initialCount: 1) {
              title
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      if (value.incremental?.some(v => v.errors?.length)) {
        throw new Error(`Unexpected on incremental response: ${inspect(value, false, Infinity)}`);
      }
      if (value.errors) {
        throw new Error(`Unexpected error: ${inspect(value.errors, false, Infinity)}`);
      }
      values.push(value);
    }
    expect(values[0]).toMatchObject({
      data: { part: { makers: [{ title: 'm1-title' }] } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: {
        part: {
          makers: [{ title: 'm1-title' }, { title: 'm2-title' }, { title: 'm3-title' }],
        },
      },
    });
    expect(requests.filter(query => query.includes('_entities')).join('\n')).not.toMatch(/@stream/);
  });
});

describe('Defer/Stream - list error paths', () => {
  it('reports each deferred list item error at its own path', async () => {
    const parts = [
      { id: '1', name: 'Bolt' },
      { id: '2', name: 'Nut' },
    ];
    const catalog = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            parts: [Part]
          }
          type Part @key(fields: "id") {
            id: ID!
            name: String
          }
        `),
        resolvers: {
          Query: { parts: () => [parts[0], null, parts[1]] },
          Part: {
            __resolveReference: (part: { id: string }) => parts.find(item => item.id === part.id),
          },
        },
      },
    ]);
    const inventory = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            ping: String
          }
          type Part @key(fields: "id") {
            id: ID!
            stock: Int
          }
        `),
        resolvers: {
          Query: { ping: () => 'ok' },
          Part: {
            __resolveReference: (part: { id: string }) => part,
            stock: () => {
              throw new Error('no stock');
            },
          },
        },
      },
    ]);
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'catalog', schema: catalog },
      { name: 'inventory', schema: inventory },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        subschemaConfig.executor = executorFromSchema(
          subschemaConfig.name === 'CATALOG' ? catalog : inventory,
        );
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse('{ parts { id ... @defer { stock } } }'),
    });
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      values.push(value);
    }
    const merged = mergeIncrementalResults(values);
    expect(merged.data).toEqual({
      parts: [{ id: '1', stock: null }, null, { id: '2', stock: null }],
    });
    expect(merged.errors?.map(error => error.path)).toEqual([
      ['parts', 0, 'stock'],
      ['parts', 2, 'stock'],
    ]);
  });
});

describe('Defer/Stream - deferred field whose name is another field alias', () => {
  const booksSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          book: Book
        }

        type Book @key(fields: "id") {
          id: ID!
          kind: String
        }
      `),
      resolvers: {
        Query: {
          book: () => ({ id: 'b1' }),
        },
        Book: {
          __resolveReference: () => ({ id: 'b1' }),
          kind: () => 'KIND',
        },
      },
    },
  ]);
  const catalogSubgraph = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          catalogVersion: String
        }

        type Book @key(fields: "id") {
          id: ID!
          title: String
        }
      `),
      resolvers: {
        Query: {
          catalogVersion: () => 'v1',
        },
        Book: {
          __resolveReference: () => ({ id: 'b1' }),
          title: () => 'TITLE',
        },
      },
    },
  ]);
  const booksServer = createYoga({
    logging: false,
    schema: booksSubgraph,
    plugins: [useDeferStream()],
  });
  const catalogServer = createYoga({
    logging: false,
    schema: catalogSubgraph,
    plugins: [useDeferStream()],
  });
  const disposableStack = new AsyncDisposableStack();
  let schema: GraphQLSchema;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'books', schema: booksSubgraph },
      { name: 'catalog', schema: catalogSubgraph },
    ]);
    schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const subgraphName = subschemaConfig.name.toLowerCase();
        const server = subgraphName === 'books' ? booksServer : catalogServer;
        const origExecutor = disposableStack.use(
          buildHTTPExecutor({
            endpoint: `http://localhost/${subgraphName}/graphql`,
            fetch: server.fetch,
          }),
        );
        subschemaConfig.executor = execReq => origExecutor(execReq);
      },
    });
  });

  afterAll(() => disposableStack.disposeAsync());

  async function execute(query: string) {
    const result = await normalizedExecutor({
      schema,
      document: parse(query),
    });
    if (!Array.isArray(result) && !(Symbol.asyncIterator in Object(result))) {
      return result as ExecutionResult;
    }
    assertAsyncIterable(result);
    const values: ExecutionResult[] = [];
    for await (const value of result) {
      if (value.errors) {
        throw new Error(`Unexpected error: ${inspect(value.errors, false, Infinity)}`);
      }
      values.push(value);
    }
    return mergeIncrementalResults(values);
  }

  it('returns the deferred title when a sibling alias reuses that name', async () => {
    await expect(execute('{ book { id title: kind ... @defer { x: title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'KIND', x: 'TITLE' } },
    });
  });

  it('returns the same title without the alias and without @defer', async () => {
    await expect(execute('{ book { id kind ... @defer { title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', kind: 'KIND', title: 'TITLE' } },
    });
    await expect(execute('{ book { id title: kind x: title } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'KIND', x: 'TITLE' } },
    });
  });
});
