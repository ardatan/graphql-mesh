import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type InlineFragmentNode,
  type SelectionSetNode,
} from 'graphql';
import {
  createStitchTypenameField,
  isMarkedPlannerStitchTypenameInject,
  STITCH_TYPENAME_RESPONSE_KEY,
} from '../../../../src/backbone/execute/runtimeTypename.js';
import { ensureTypename } from '../../../../src/backbone/plan/selection/setBasics.js';

function field(name: string, alias?: string, directives?: DirectiveNode[]): FieldNode {
  return {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: name },
    ...(alias ? { alias: { kind: Kind.NAME, value: alias } } : {}),
    ...(directives ? { directives } : {}),
  };
}

function includeIf(variable: string): DirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'include' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'if' },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: variable } },
      },
    ],
  };
}

function onType(
  typeName: string,
  selections: FieldNode[],
  directives?: DirectiveNode[],
): InlineFragmentNode {
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: typeName } },
    selectionSet: { kind: Kind.SELECTION_SET, selections },
    ...(directives ? { directives } : {}),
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
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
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

  it('allocates a collision-free private alias when the client already spells __stitch_typename', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('__typename', STITCH_TYPENAME_RESPONSE_KEY), field('id', '__typename')],
    };
    const out = ensureTypename(input);
    expect(topLevelFieldKeys(out)).toEqual([
      `${STITCH_TYPENAME_RESPONSE_KEY}_2`,
      STITCH_TYPENAME_RESPONSE_KEY,
      '__typename',
    ]);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[1] as FieldNode)).toBe(false);
  });

  it('skips sibling-reserved private aliases when allocating', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id', '__typename')],
    };
    const out = ensureTypename(
      input,
      new Set([STITCH_TYPENAME_RESPONSE_KEY, `${STITCH_TYPENAME_RESPONSE_KEY}_2`]),
    );
    expect(topLevelFieldKeys(out)).toEqual([`${STITCH_TYPENAME_RESPONSE_KEY}_3`, '__typename']);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
  });

  it('aliases when a sibling reserved the __typename response key', () => {
    // Sibling occurrence selected `__typename: id`; reservation claims
    // `__typename` so this inject must not emit a plain `__typename` field.
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('title')],
    };
    const out = ensureTypename(input, new Set(['__typename']));
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, 'title']);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
  });

  it('still injects plain __typename when reserved keys omit meta typename', () => {
    // Partition skips canonical meta `__typename` from sibling reservation so
    // common queries do not force private aliases (plan-time stamp blowup).
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('title')],
    };
    const out = ensureTypename(input, new Set(['id', 'title']));
    expect(topLevelFieldKeys(out)).toEqual(['__typename', 'title']);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(false);
  });

  it('avoids a later sibling client __stitch_typename whether reserved before or after', () => {
    // Partition must pass nested keys from every sibling occurrence (not only
    // earlier available pushes). Both orders reserve the client key the same way.
    const earlierOwnsTypename: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id', '__typename')],
    };
    const laterClientStitch = new Set([STITCH_TYPENAME_RESPONSE_KEY]);
    const earlyFirst = ensureTypename(earlierOwnsTypename, laterClientStitch);
    expect(topLevelFieldKeys(earlyFirst)).toEqual([
      `${STITCH_TYPENAME_RESPONSE_KEY}_2`,
      '__typename',
    ]);

    const laterOwnsTypename: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id', '__typename')],
    };
    const earlierClientStitch = new Set([STITCH_TYPENAME_RESPONSE_KEY]);
    const lateFirst = ensureTypename(laterOwnsTypename, earlierClientStitch);
    expect(topLevelFieldKeys(lateFirst)).toEqual([
      `${STITCH_TYPENAME_RESPONSE_KEY}_2`,
      '__typename',
    ]);
  });

  it('does not double-inject when a planner-marked private alias is already present', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [createStitchTypenameField(), field('id', '__typename')],
    };
    const out = ensureTypename(input);
    expect(out.selections).toHaveLength(2);
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, '__typename']);
  });

  it('still injects when the only __typename is inside an @include fragment', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id'), onType('Site', [field('__typename')], [includeIf('show')])],
    };
    const out = ensureTypename(input);
    // Same-scope fragment already claims the `__typename` response key, so the
    // planner injects the private alias (valid even when $show is true).
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, 'id']);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
  });

  it('still injects when the only __typename is inside a typed member fragment', () => {
    const input: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [field('id'), onType('Site', [field('__typename')])],
    };
    const out = ensureTypename(input);
    // Typed member coverage is not universal — inject private metadata so other
    // abstract members still get a runtime type without a response-key clash.
    expect(topLevelFieldKeys(out)).toEqual([STITCH_TYPENAME_RESPONSE_KEY, 'id']);
    expect(isMarkedPlannerStitchTypenameInject(out.selections[0] as FieldNode)).toBe(true);
  });
});
