import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { andRunIf, asRunIfDnf, neverRunIf, orRunIf } from '../../../runIf.js';
import type { StitchRunIf } from '../../../types.js';
import { skipIncludeGateFromDirectives } from '../../local/nodeMetaMore.js';

/** `@skip` / `@include` conditions under which a field is fetched. Absent means always. */
export type Gate = StitchRunIf | undefined;

export function withDirectives(gate: Gate, directives: readonly DirectiveNode[] | undefined): Gate {
  if (!directives?.length) {
    return gate;
  }
  const own = skipIncludeGateFromDirectives(directives);
  if ('omit' in own) {
    return neverRunIf();
  }
  return own.clauses.length ? andRunIf(gate, [own.clauses]) : gate;
}

export function anyGate(gates: readonly Gate[]): Gate {
  return gates.reduce((acc, gate) => orRunIf(acc, gate));
}

/** True when `supplier` is fetched whenever `consumer` is. */
export function gateCovers(supplier: Gate, consumer: Gate): boolean {
  const have = asRunIfDnf(supplier);
  if (!have) {
    return true;
  }
  const need = asRunIfDnf(consumer);
  return (
    !!need &&
    need.every(group =>
      have.some(option =>
        option.every(c => group.some(n => n.variable === c.variable && n.equals === c.equals)),
      ),
    )
  );
}

function nestedFields(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  gate: Gate,
  out: Array<{ field: FieldNode; gate: Gate }> = [],
) {
  for (const sel of selections) {
    const own = withDirectives(gate, sel.directives);
    if (sel.kind === Kind.FIELD) {
      out.push({ field: sel, gate: own });
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      nestedFields(sel.selectionSet.selections, fragments, own, out);
    } else {
      const fragment = fragments[sel.name.value];
      if (fragment) {
        nestedFields(fragment.selectionSet.selections, fragments, own, out);
      }
    }
  }
  return out;
}

/** Gate under which `source` holds every child that `needed` selects. */
export function nestedGate(
  source: SelectionSetNode,
  needed: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
): Gate {
  const have = nestedFields(source.selections, fragments, undefined);
  let gate: Gate;
  for (const { field: child } of nestedFields(needed.selections, fragments, undefined)) {
    if (child.name.value === '__typename') {
      continue;
    }
    const key = child.alias?.value ?? child.name.value;
    const matches = have
      .filter(({ field }) => (field.alias?.value ?? field.name.value) === key)
      .map(({ field, gate: own }) =>
        child.selectionSet && field.selectionSet
          ? andRunIf(own, nestedGate(field.selectionSet, child.selectionSet, fragments))
          : own,
      );
    if (matches.length) {
      gate = andRunIf(gate, anyGate(matches));
    }
  }
  return gate;
}
