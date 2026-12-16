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
  it('forwards noFiles from options to the delegated request', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const info = fakeInfo();

    await batchDelegateToSchema({
      schema: {
        schema,
        executor: (request: ExecutionRequest) => {
          seen.push(request as ExecutionRequest & { noFiles?: boolean });
          return { data: { usersByIds: [{ id: '1' }] } };
        },
      } as any,
      context: {},
      info,
      key: '1',
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
      valuesFromResults: (results: any) => results,
      noFiles: true,
    });

    expect(seen[0]!.noFiles).toBe(true);
  });

  it('forwards noFiles from lazyOptionsFn to the delegated request', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const info = fakeInfo();
    const baseSchema = {
      schema,
      executor: (request: ExecutionRequest) => {
        seen.push(request as ExecutionRequest & { noFiles?: boolean });
        return { data: { usersByIds: [{ id: '1' }] } };
      },
    } as any;

    await batchDelegateToSchema({
      schema: baseSchema,
      context: {},
      info,
      key: '1',
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
      valuesFromResults: (results: any) => results,
      lazyOptionsFn: options => ({
        ...options,
        args: { ids: ['1'] },
        noFiles: true,
      }),
    });

    expect(seen[0]!.noFiles).toBe(true);
  });
});
