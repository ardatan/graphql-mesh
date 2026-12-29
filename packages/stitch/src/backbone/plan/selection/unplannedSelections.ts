import {
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type InlineFragmentNode,
  type SelectionNode,
} from 'graphql';
import { sharesFragments } from '../../referencedFragments.js';
import { selectionSetOf } from './setBasics.js';

const responseKeyOf = (field: FieldNode) => field.alias?.value ?? field.name.value;

type Cover = {
  fields: Map<string, FieldNode[]>;
  spreads: Set<string>;
};

/**
 * The part of `selections` that `planned` does not contain, compared by response key.
 *
 * A delegation map can hold a trimmed copy of a client field, for example `item { title }` for
 * `item { title reviews { author { name } } }`. Planning the trimmed copy must not count as
 * planning the rest of that field.
 *
 * Named fragments that would grow too large when expanded stay spreads.
 */
export function unplannedSelections(
  selections: readonly SelectionNode[],
  planned: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  return sharesFragments(fragments)
    ? sharedUnplanned(selections, planned, fragments)
    : expandedUnplanned(selections, planned, fragments);
}

function sharedUnplanned(
  selections: readonly SelectionNode[],
  planned: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  return restOf(selections, coverOf(planned, fragments), fragments, new Map(), new Set());
}

function spreadKey(sel: Extract<SelectionNode, { kind: Kind.FRAGMENT_SPREAD }>): string {
  const gates = (sel.directives ?? [])
    .map(directive => directive.name.value)
    .sort()
    .join(',');
  return `${sel.name.value}\0${gates}`;
}

function coverOf(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string> = new Set(),
): Cover {
  const fields = new Map<string, FieldNode[]>();
  const spreads = new Set<string>();
  const walk = (sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        const key = responseKeyOf(sel);
        const list = fields.get(key);
        if (list) {
          list.push(sel);
        } else {
          fields.set(key, [sel]);
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        walk(sel.selectionSet.selections);
        continue;
      }
      spreads.add(spreadKey(sel));
      if (seen.has(sel.name.value)) {
        continue;
      }
      seen.add(sel.name.value);
      const fragment = fragments[sel.name.value];
      if (fragment) {
        walk(fragment.selectionSet.selections);
      }
    }
  };
  walk(selections);
  return { fields, spreads };
}

function restOf(
  selections: readonly SelectionNode[],
  cover: Cover,
  fragments: Record<string, FragmentDefinitionNode>,
  memo: Map<string, SelectionNode[]>,
  visiting: Set<string>,
): SelectionNode[] {
  const rest: SelectionNode[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const same = cover.fields.get(responseKeyOf(sel)) ?? [];
      if (!same.length) {
        rest.push(sel);
      } else if (sel.selectionSet) {
        const nested = sharedUnplanned(
          sel.selectionSet.selections,
          same.flatMap(field => field.selectionSet?.selections ?? []),
          fragments,
        );
        if (nested.length) {
          rest.push({ ...sel, selectionSet: selectionSetOf(nested) });
        }
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && cover.spreads.has(spreadKey(sel))) {
      continue;
    }
    const fragment = sel.kind === Kind.INLINE_FRAGMENT ? sel : inlineOf(sel, fragments);
    const spreadName = sel.kind === Kind.FRAGMENT_SPREAD ? sel.name.value : '';
    const memoKey = sel.kind === Kind.FRAGMENT_SPREAD ? `${spreadName}\0${spreadKey(sel)}` : '';
    if (spreadName && visiting.has(spreadName)) {
      continue;
    }
    let nested = memoKey ? memo.get(memoKey) : undefined;
    if (nested == null) {
      if (spreadName) {
        visiting.add(spreadName);
      }
      nested = restOf(fragment.selectionSet.selections, cover, fragments, memo, visiting);
      if (spreadName) {
        visiting.delete(spreadName);
        memo.set(memoKey, nested);
      }
    }
    if (!nested.length) {
      continue;
    }
    if (
      sel.kind === Kind.FRAGMENT_SPREAD &&
      nested.length === fragment.selectionSet.selections.length &&
      nested.every((node, index) => node === fragment.selectionSet.selections[index])
    ) {
      rest.push(sel);
      continue;
    }
    rest.push({ ...fragment, selectionSet: selectionSetOf(nested) });
  }
  return rest;
}

function inlineOf(
  sel: Extract<SelectionNode, { kind: Kind.FRAGMENT_SPREAD }>,
  fragments: Record<string, FragmentDefinitionNode>,
): InlineFragmentNode {
  const fragment = fragments[sel.name.value];
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: fragment?.typeCondition,
    directives: sel.directives,
    selectionSet: fragment?.selectionSet ?? selectionSetOf([]),
  };
}

function expandedUnplanned(
  selections: readonly SelectionNode[],
  planned: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  const plannedFields: FieldNode[] = [];
  const plannedFragments: InlineFragmentNode[] = [];
  for (const sel of planned) {
    if (sel.kind === Kind.FIELD) {
      plannedFields.push(sel);
    } else {
      plannedFragments.push(toInlineFragment(sel, fragments));
    }
  }
  const rest: SelectionNode[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const same = plannedFields.filter(p => responseKeyOf(p) === responseKeyOf(sel));
      if (!same.length) {
        rest.push(sel);
      } else if (sel.selectionSet) {
        const nested = expandedUnplanned(
          sel.selectionSet.selections,
          same.flatMap(p => p.selectionSet?.selections ?? []),
          fragments,
        );
        if (nested.length) {
          rest.push({ ...sel, selectionSet: selectionSetOf(nested) });
        }
      }
      continue;
    }
    const fragment = toInlineFragment(sel, fragments);
    const typeCondition = fragment.typeCondition?.name.value;
    // Fields planned without a type condition also cover every fragment.
    const nested = expandedUnplanned(
      fragment.selectionSet.selections,
      [
        ...plannedFields,
        ...plannedFragments
          .filter(p => p.typeCondition?.name.value === typeCondition)
          .flatMap(p => p.selectionSet.selections),
      ],
      fragments,
    );
    if (nested.length) {
      rest.push({ ...fragment, selectionSet: selectionSetOf(nested) });
    }
  }
  return rest;
}

function toInlineFragment(
  sel: Exclude<SelectionNode, FieldNode>,
  fragments: Record<string, FragmentDefinitionNode>,
): InlineFragmentNode {
  if (sel.kind === Kind.INLINE_FRAGMENT) {
    return sel;
  }
  const fragment = fragments[sel.name.value];
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: fragment?.typeCondition,
    directives: sel.directives,
    selectionSet: fragment?.selectionSet ?? selectionSetOf([]),
  };
}
