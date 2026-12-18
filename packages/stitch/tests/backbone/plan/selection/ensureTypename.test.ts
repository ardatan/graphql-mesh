import { Kind, type FieldNode, type InlineFragmentNode, type SelectionSetNode } from 'graphql';
import { ensureTypename } from '../../../../src/backbone/plan/selection/setBasics.js';

function field(name: string, alias?: string): FieldNode {
  return {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: name },
    ...(alias ? { alias: { kind: Kind.NAME, value: alias } } : {}),
  };
}

function onType(typeName: string, selections: FieldNode[]): InlineFragmentNode {
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: typeName } },
    selectionSet: { kind: Kind.SELECTION_SET, selections },
  };
}

function topLevelFieldKeys(selectionSet: SelectionSetNode): string[] {
  return selectionSet.selections.flatMap(sel => {
    if (sel.kind === Kind.FIELD) {
      return [sel.alias?.value ?? sel.name.value];
    }
    return [];
  });
}

describe('ensureTypename', () => {
  it('injects a plain __typename when the selection only has an aliased one', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id'), field('__typename', 'type')],
    };
    expect(topLevelFieldKeys(ensureTypename(input))).toEqual(['__typename', 'id', 'type']);
  });

  it('does not inject when a field already owns the __typename response key', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', 'type'), field('id', '__typename')],
    };
    const out = ensureTypename(input);
    expect(topLevelFieldKeys(out)).toEqual(['type', '__typename']);
    expect(out.selections).toHaveLength(2);
  });

  it('does not inject when a same-scope inline fragment owns the __typename response key', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', 'type'), onType('Site', [field('id', '__typename')])],
    };
    const out = ensureTypename(input);
    expect(out.selections).toHaveLength(2);
    expect(topLevelFieldKeys(out)).toEqual(['type']);
  });

  it('still injects when only a nested field selection owns __typename', () => {
    const nestedOwner: FieldNode = {
      ...field('site'),
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: [field('id', '__typename')],
      },
    };
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', 'type'), nestedOwner],
    };
    expect(topLevelFieldKeys(ensureTypename(input))).toEqual(['__typename', 'type', 'site']);
  });
});
