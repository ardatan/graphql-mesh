import {
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  Kind,
  parse,
  type GraphQLResolveInfo,
  type SelectionSetNode,
} from 'graphql';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { batchDelegateToSchema } from '../src/index.js';

const UserType = new GraphQLObjectType({
  name: 'User',
  fields: {
    id: { type: new GraphQLNonNull(GraphQLString) },
  },
});

const QueryType = new GraphQLObjectType({
  name: 'Query',
  fields: {
    usersByIds: {
      type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(UserType))),
      args: {
        ids: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))) },
      },
      resolve: () => {
        throw new Error('should use the executor');
      },
    },
  },
});

const schema = new GraphQLSchema({ query: QueryType });

const userSelectionSet: SelectionSetNode = {
  kind: Kind.SELECTION_SET,
  selections: [
    {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'id' },
    },
  ],
};

function fakeInfo(): GraphQLResolveInfo {
  const document = parse('{ usersByIds { id } }');
  const fieldNode = (document.definitions[0] as any).selectionSet.selections[0];
  return {
    fieldName: 'usersByIds',
    fieldNodes: [fieldNode],
    returnType: QueryType.getFields().usersByIds.type,
    parentType: QueryType,
    path: { prev: undefined, key: 'usersByIds' },
    schema,
    fragments: {},
    rootValue: {},
    operation: document.definitions[0] as any,
    variableValues: {},
  } as unknown as GraphQLResolveInfo;
}

describe('batchDelegateToSchema noFiles', () => {
  it('ANDs noFiles across keys that share a loader batch', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const executor = (request: ExecutionRequest) => {
      seen.push(request as ExecutionRequest & { noFiles?: boolean });
      const ids = (request as any).args?.ids ?? (request.variables as any)?.ids ?? [];
      return { data: { usersByIds: ids.map((id: string) => ({ id })) } };
    };
    const subschema = { schema, executor };
    const base = {
      schema: subschema as any,
      context,
      info,
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
      valuesFromResults: (results: any) => results,
      dataLoaderOptions: { cache: false },
    };

    const results = await Promise.all([
      batchDelegateToSchema({ ...base, key: '1', noFiles: true }),
      batchDelegateToSchema({ ...base, key: '2' }),
    ]);

    expect(results).toEqual([{ id: '1' }, { id: '2' }]);
    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBeUndefined();
  });

  it('keeps noFiles when every key in the shared loader batch opted in', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const executor = (request: ExecutionRequest) => {
      seen.push(request as ExecutionRequest & { noFiles?: boolean });
      const ids = (request as any).args?.ids ?? (request.variables as any)?.ids ?? [];
      return { data: { usersByIds: ids.map((id: string) => ({ id })) } };
    };
    const subschema = { schema, executor };
    const base = {
      schema: subschema as any,
      context,
      info,
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
      valuesFromResults: (results: any) => results,
      dataLoaderOptions: { cache: false },
    };

    const results = await Promise.all([
      batchDelegateToSchema({ ...base, key: '1', noFiles: true }),
      batchDelegateToSchema({ ...base, key: '2', noFiles: true }),
    ]);

    expect(results).toEqual([{ id: '1' }, { id: '2' }]);
    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBe(true);
  });
});
