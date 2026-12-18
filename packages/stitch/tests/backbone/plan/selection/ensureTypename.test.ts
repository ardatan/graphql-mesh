import { Kind, type FieldNode, type InlineFragmentNode, type SelectionSetNode } from 'graphql';
import { STITCH_TYPENAME_RESPONSE_KEY } from '../../../../src/backbone/execute/runtimeTypename.js';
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

  it('injects a private alias when a field already owns the __typename response key', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', 'type'), field('id', '__typename')],
    };
    const out = ensureTypename(input);
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, 'type', '__typename']);
    expect(out.selections).toHaveLength(3);
  });

  it('injects a private alias when a same-scope inline fragment owns __typename', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', 'type'), onType('Site', [field('id', '__typename')])],
    };
    const out = ensureTypename(input);
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, 'type']);
    expect(out.selections).toHaveLength(3);
  });

  it('still injects plain __typename when only a nested field selection owns the key', () => {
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

  it('does not double-inject when a private alias is already present', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', STITCH_TYPENAME_RESPONSE_KEY), field('id', '__typename')],
    };
    const out = ensureTypename(input);
    expect(out.selections).toHaveLength(2);
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, '__typename']);
  });
});
