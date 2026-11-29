import { parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../../src/backbone/index';
import { stitchSchemas } from '../../src/stitchSchemas';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('mixed introspection (CR 04ea4644)', () => {
  test('mixed color + __type returns both roots', async () => {
    const a = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          color: String
        }
      `,
      resolvers: { Query: { color: () => 'red' } },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: a }] });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(`{ color __type(name: "Query") { name } }`),
      variables: {},
      context: {},
    });
    expect(result).toEqual({
      data: { color: 'red', __type: { name: 'Query' } },
    });
  });

  test('aliased __type alongside ordinary field', async () => {
    const a = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          color: String
        }
      `,
      resolvers: { Query: { color: () => 'blue' } },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: a }] });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(`{ color info: __type(name: "Query") { name kind } }`),
      variables: {},
      context: {},
    });
    expect(result).toEqual({
      data: { color: 'blue', info: { name: 'Query', kind: 'OBJECT' } },
    });
  });
});
