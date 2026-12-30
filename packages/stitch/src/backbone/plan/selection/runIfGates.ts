import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
} from 'graphql';
import type { StitchRunIfClause } from '../../types.js';
import { stampSkipIncludeOntoFields } from './skipIncludeStamp.js';

/** Build `@include`/`@skip` AST from a single runIf AND-group. */
export function directivesFromRunIfClauses(clauses: readonly StitchRunIfClause[]): DirectiveNode[] {
  return clauses.map(c => ({
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: c.equals ? 'include' : 'skip' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'if' },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: c.variable } },
      },
    ],
  }));
}

/**
 * GraphQL forbids repeating `@skip`/`@include` on one location. When planning
 * stamped multiple same-name gates onto a field, rewrite into nested inline
 * fragments (outer AND) before placing the field in a subgraph selection set.
 */
export function fieldToSelectionNestingSkipInclude(field: FieldNode): SelectionNode {
  const dirs = field.directives ?? [];
  const otherDirs = dirs.filter(d => d.name.value !== 'skip' && d.name.value !== 'include');
  const includes = dirs.filter(d => d.name.value === 'include');
  const skips = dirs.filter(d => d.name.value === 'skip');
  if (includes.length <= 1 && skips.length <= 1) {
    return field;
  }
  // Innermost field keeps its own first include/skip; parents (appended by
  // stampSkipIncludeOntoFields) wrap as outer inline-fragment scopes.
  const onField: DirectiveNode[] = [...otherDirs];
  if (includes.length) {
    onField.push(includes[0]!);
  }
  if (skips.length) {
    onField.push(skips[0]!);
  }
  let sel: SelectionNode = {
    ...field,
    directives: onField.length ? onField : undefined,
  };
  for (const g of [...includes.slice(1), ...skips.slice(1)]) {
    sel = {
      kind: Kind.INLINE_FRAGMENT,
      directives: [g],
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: [sel],
      },
    };
  }
  return sel;
}

export function flattenToFieldNodes(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): FieldNode[] {
  return flattenFields(selections, fragments, {});
}

type FlattenedFragments = { memo?: Map<string, FieldNode[]>; visiting?: Set<string> };

function flattenFields(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  state: FlattenedFragments,
): FieldNode[] {
  const fieldNodes: FieldNode[] = [];
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      fieldNodes.push(selection);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      fieldNodes.push(
        ...stampSkipIncludeOntoFields(
          flattenFields(selection.selectionSet.selections, fragments, state),
          selection.directives,
        ),
      );
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      const memo = (state.memo ??= new Map());
      const visiting = (state.visiting ??= new Set());
      if (!fragment || visiting.has(selection.name.value)) {
        continue;
      }
      let flattened = memo.get(selection.name.value);
      if (!flattened) {
        visiting.add(selection.name.value);
        flattened = flattenFields(fragment.selectionSet.selections, fragments, state);
        visiting.delete(selection.name.value);
        memo.set(selection.name.value, flattened);
      }
      fieldNodes.push(
        ...stampSkipIncludeOntoFields(flattened, [
          ...(fragment.directives ?? []),
          ...(selection.directives ?? []),
        ]),
      );
    }
  }
  return fieldNodes;
}

/**
 * Replace each inline fragment without a type condition by its selections, which
 * keep its `@skip` / `@include`. Unlike {@link flattenToFieldNodes}, type
 * conditions inside it stay.
 */
export function unwrapUntypedFragments(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  return selections.flatMap(selection => {
    if (selection.kind !== Kind.INLINE_FRAGMENT || selection.typeCondition) {
      return [selection];
    }
    const inner = unwrapUntypedFragments(selection.selectionSet.selections, fragments);
    if (!selection.directives?.length) {
      return inner;
    }
    return inner.flatMap((sel): SelectionNode[] => {
      if (sel.kind === Kind.FIELD) {
        return stampSkipIncludeOntoFields([sel], selection.directives);
      }
      const typed = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : sel;
      return typed
        ? [
            {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: typed.typeCondition,
              directives: sel.directives,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [{ ...selection, selectionSet: typed.selectionSet }],
              },
            },
          ]
        : [];
    });
  });
}
