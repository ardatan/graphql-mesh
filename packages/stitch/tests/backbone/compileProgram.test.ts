import { Kind } from 'graphql';
import type { SelectionSetNode } from 'graphql';
import { compileStitchPlanProgram } from '../../src/backbone/compileProgram';
import type { StitchPlanNode } from '../../src/backbone/types';

const emptySelection: SelectionSetNode = {
  kind: Kind.SELECTION_SET,
  selections: [],
};

function fetch(
  id: string,
  dependsOn: string[],
  rootFieldName?: string,
): Extract<StitchPlanNode, { kind: 'Fetch' }> {
  return {
    kind: 'Fetch',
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

describe('compileStitchPlanProgram', () => {
  it('emits syncTopo for independent roots then a dependent hop', () => {
    const root: StitchPlanNode = {
      kind: 'Sequence',
      nodes: [
        {
          kind: 'Parallel',
          nodes: [fetch('f0', [], 'users'), fetch('f1', [], 'topProducts')],
        },
        fetch('f2', ['f0', 'f1']),
      ],
    };
    const program = compileStitchPlanProgram(root);
    expect(program?.mode).toBe('syncTopo');
    expect(program?.hops).toHaveLength(3);
    expect(program?.topoOrder).toEqual([0, 1, 2]);
  });

  it('falls back to dataflow when concurrent same-key roots exist', () => {
    const root: StitchPlanNode = {
      kind: 'Parallel',
      nodes: [fetch('f0', [], 'me'), fetch('f1', [], 'me')],
    };
    const program = compileStitchPlanProgram(root);
    expect(program?.mode).toBe('dataflow');
  });

  it('skips Island plans', () => {
    const root: StitchPlanNode = {
      kind: 'Island',
      id: 'i0',
      dependsOn: [],
      parentTypeName: 'Query',
      fieldNode: {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: 'hello' },
      },
    };
    expect(compileStitchPlanProgram(root)).toBeUndefined();
  });
});
