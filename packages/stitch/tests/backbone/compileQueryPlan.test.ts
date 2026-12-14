import { Kind } from 'graphql';
import type { SelectionSetNode } from 'graphql';
import { compileQueryPlanNodes } from '../../src/backbone/compileQueryPlan';
import { tryCompileBatchFetch } from '../../src/backbone/execute/compiledBatch';
import type { QueryPlanBuildNode } from '../../src/backbone/types';

const emptySelection: SelectionSetNode = {
  kind: Kind.SELECTION_SET,
  selections: [],
};

function fetch(
  id: string,
  dependsOn: string[],
  rootFieldName?: string,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  return {
    kind: 'FetchNode',
    id,
    dependsOn,
    subschema: { name: 'S' } as any,
    selectionSet: emptySelection,
    ...(rootFieldName
      ? {
          rootField: {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: rootFieldName },
          },
        }
      : { entityTypeName: 'User', flattenPaths: [['users']] }),
  };
}

describe('compileQueryPlanNodes', () => {
  it('emits syncTopo for independent roots then a dependent node', () => {
    const root: QueryPlanBuildNode = {
      kind: 'Sequence',
      nodes: [
        {
          kind: 'Parallel',
          nodes: [fetch('f0', [], 'users'), fetch('f1', [], 'topProducts')],
        },
        fetch('f2', ['f0', 'f1']),
      ],
    };
    const execution = compileQueryPlanNodes(root);
    expect(execution?.mode).toBe('syncTopo');
    expect(execution?.nodes).toHaveLength(3);
    expect(execution?.topoOrder).toEqual([0, 1, 2]);
  });

  it('falls back to dataflow when concurrent same-key roots exist', () => {
    const root: QueryPlanBuildNode = {
      kind: 'Parallel',
      nodes: [fetch('f0', [], 'me'), fetch('f1', [], 'me')],
    };
    const execution = compileQueryPlanNodes(root);
    expect(execution?.mode).toBe('dataflow');
  });

  it('falls back to dataflow when concurrent roots share an alias', () => {
    const users = fetch('f0', [], 'users');
    users.rootField = {
      kind: Kind.FIELD,
      alias: { kind: Kind.NAME, value: 'me' },
      name: { kind: Kind.NAME, value: 'users' },
    };
    const viewer = fetch('f1', [], 'viewer');
    viewer.rootField = {
      kind: Kind.FIELD,
      alias: { kind: Kind.NAME, value: 'me' },
      name: { kind: Kind.NAME, value: 'viewer' },
    };
    const execution = compileQueryPlanNodes({
      kind: 'Parallel',
      nodes: [users, viewer],
    });
    expect(execution?.mode).toBe('dataflow');
  });

  it('keeps Island plans on dataflow', () => {
    const root: QueryPlanBuildNode = {
      kind: 'IslandNode',
      id: 'i0',
      dependsOn: [],
      parentTypeName: 'Query',
      fieldNode: {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: 'hello' },
      },
    };
    const execution = compileQueryPlanNodes(root);
    expect(execution?.mode).toBe('dataflow');
    expect(execution?.nodes).toHaveLength(1);
  });

  it('compiles mixed-type BatchFetch via tryCompileBatchFetch', () => {
    const leafSelection: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'id' } }],
    };
    const subschema = {
      name: 'S',
      merge: {
        User: {
          fieldName: '_entities',
          key: (o: { id: string }) => ({ __typename: 'User', id: o.id }),
          argsFromKeys: (keys: unknown[]) => ({ representations: keys }),
        },
        Product: {
          fieldName: '_entities',
          key: (o: { id: string }) => ({ __typename: 'Product', id: o.id }),
          argsFromKeys: (keys: unknown[]) => ({ representations: keys }),
        },
      },
    };
    const node = {
      kind: 'BatchFetchNode' as const,
      id: 'b0',
      dependsOn: [] as string[],
      subschema,
      document: { kind: Kind.DOCUMENT, definitions: [] },
      aliases: [
        {
          entityTypeName: 'User',
          selectionSet: leafSelection,
          flattenPaths: [['users']],
        },
        {
          entityTypeName: 'Product',
          selectionSet: leafSelection,
          flattenPaths: [['products']],
        },
      ],
    };
    const compiled = tryCompileBatchFetch(node as any);
    expect(compiled).not.toBeNull();
    expect(compiled!.entries).toHaveLength(2);
    expect(compiled!.fieldName).toBe('_entities');
    expect(compiled!.entries[0]!.key({ id: 'u1' })).toEqual({ __typename: 'User', id: 'u1' });
    expect(compiled!.entries[1]!.key({ id: 'p1' })).toEqual({
      __typename: 'Product',
      id: 'p1',
    });
  });
});
