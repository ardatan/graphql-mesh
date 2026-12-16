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
import { batchDelegateToSchema, createBatchDelegateFn } from '../src/index.js';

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

function baseOptions(context: Record<string, any>, info: GraphQLResolveInfo) {
  return {
    schema: {
      schema,
      executor: (request: ExecutionRequest) => {
        const ids = (request as any).args?.ids ?? (request.variables as any)?.ids ?? [];
        return { data: { usersByIds: ids.map((id: string) => ({ id })) } };
      },
    } as any,
    context,
    info,
    fieldName: 'usersByIds',
    returnType: QueryType.getFields().usersByIds.type,
    selectionSet: userSelectionSet,
    argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
    valuesFromResults: (results: any) => results,
    dataLoaderOptions: { cache: false },
  };
}

describe('batchDelegateToSchema noFiles', () => {
  it('ANDs noFiles across keys that share a loader batch', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const base = baseOptions(context, info);
    base.schema = {
      schema,
      executor: (request: ExecutionRequest) => {
        seen.push(request as ExecutionRequest & { noFiles?: boolean });
        const ids = (request as any).args?.ids ?? (request.variables as any)?.ids ?? [];
        return { data: { usersByIds: ids.map((id: string) => ({ id })) } };
      },
    } as any;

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
    const base = baseOptions(context, info);
    base.schema = {
      schema,
      executor: (request: ExecutionRequest) => {
        seen.push(request as ExecutionRequest & { noFiles?: boolean });
        const ids = (request as any).args?.ids ?? (request.variables as any)?.ids ?? [];
        return { data: { usersByIds: ids.map((id: string) => ({ id })) } };
      },
    } as any;

    const results = await Promise.all([
      batchDelegateToSchema({ ...base, key: '1', noFiles: true }),
      batchDelegateToSchema({ ...base, key: '2', noFiles: true }),
    ]);

    expect(results).toEqual([{ id: '1' }, { id: '2' }]);
    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBe(true);
  });

  it('lets lazyOptionsFn override argsFromKeys', async () => {
    const seen: any[] = [];
    const context = {};
    const info = fakeInfo();
    const base = baseOptions(context, info);
    base.schema = {
      schema,
      executor: (request: ExecutionRequest) => {
        seen.push(request.variables);
        return { data: { usersByIds: [{ id: 'lazy' }] } };
      },
    } as any;

    await batchDelegateToSchema({
      ...base,
      key: '1',
      lazyOptionsFn: () =>
        ({
          schema: base.schema,
          info: base.info,
          context: base.context,
          fieldName: base.fieldName,
          returnType: base.returnType,
          selectionSet: base.selectionSet,
          // Overrides argsFromKeys({ ids: ['1'] }).
          args: { ids: ['lazy'] },
        }) as any,
    });

    expect(seen).toEqual([{ ids: ['lazy'] }]);
  });

  it('records noFiles for createBatchDelegateFn array keys as one load identity', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const delegate = createBatchDelegateFn({
      schema: {
        schema,
        executor: (request: ExecutionRequest) => {
          seen.push(request as ExecutionRequest & { noFiles?: boolean });
          return { data: { usersByIds: [{ id: '1' }, { id: '2' }] } };
        },
      } as any,
      context,
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      // Receive the tuple key as a single load entry (not loadMany elements).
      argsFromKeys: (keys: ReadonlyArray<any>) => ({ ids: keys[0] }),
      valuesFromResults: (results: any) => results,
      dataLoaderOptions: { cache: false },
    });

    await Promise.all([
      delegate({ info, key: ['1', '2'], noFiles: true } as any),
      delegate({ info, key: ['3', '4'] } as any),
    ]);

    expect(seen.length).toBe(1);
    // Mixed opt-in across two tuple loads must drop noFiles.
    expect(seen[0]!.noFiles).toBeUndefined();
  });

  it('does not require JSON-serializable keys when a custom cacheKeyFn is set', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const key = { id: '1', n: 1n };

    await batchDelegateToSchema({
      ...baseOptions(context, info),
      schema: {
        schema,
        executor: (request: ExecutionRequest) => {
          seen.push(request as ExecutionRequest & { noFiles?: boolean });
          return { data: { usersByIds: [{ id: '1' }] } };
        },
      } as any,
      key,
      argsFromKeys: (keys: ReadonlyArray<{ id: string }>) => ({
        ids: keys.map(k => k.id),
      }),
      dataLoaderOptions: {
        cache: false,
        cacheKeyFn: (k: { id: string }) => k.id,
      },
      noFiles: true,
    });

    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBe(true);
  });

  it('does not serialize keys for tracking when cache is false', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const key = { id: '1', n: 1n };

    await batchDelegateToSchema({
      ...baseOptions(context, info),
      schema: {
        schema,
        executor: (request: ExecutionRequest) => {
          seen.push(request as ExecutionRequest & { noFiles?: boolean });
          return { data: { usersByIds: [{ id: '1' }] } };
        },
      } as any,
      key,
      argsFromKeys: (keys: ReadonlyArray<{ id: string }>) => ({
        ids: keys.map(k => k.id),
      }),
      dataLoaderOptions: { cache: false },
      noFiles: true,
    });

    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBe(true);
  });

  it('honors factory-level noFiles when the call omits it', async () => {
    const seen: Array<ExecutionRequest & { noFiles?: boolean }> = [];
    const context = {};
    const info = fakeInfo();
    const delegate = createBatchDelegateFn({
      schema: {
        schema,
        executor: (request: ExecutionRequest) => {
          seen.push(request as ExecutionRequest & { noFiles?: boolean });
          return { data: { usersByIds: [{ id: '1' }] } };
        },
      } as any,
      context,
      fieldName: 'usersByIds',
      returnType: QueryType.getFields().usersByIds.type,
      selectionSet: userSelectionSet,
      argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
      valuesFromResults: (results: any) => results,
      dataLoaderOptions: { cache: false },
      noFiles: true,
    });

    await delegate({ info, key: '1' } as any);

    expect(seen.length).toBe(1);
    expect(seen[0]!.noFiles).toBe(true);
  });
});
