import { Kind, type SelectionSetNode } from 'graphql';
import { asRunIfDnf, isNeverRunIf } from '../../runIf.js';
import type { StitchRunIf } from '../../types.js';
import { directivesFromRunIfClauses } from './runIfGates.js';
import { selectionSetOf } from './setBasics.js';

/**
 * Puts the `runIf` of a BatchFetch alias on its fields, so that `depot { dock @skip(if: $b) }`
 * becomes `depot @skip(if: $b) { dock @skip(if: $b) }` and selects nothing when `$b` is true.
 */
export function withGateOnFields(
  selectionSet: SelectionSetNode,
  runIf: StitchRunIf | undefined,
): SelectionSetNode {
  const gate = asRunIfDnf(runIf);
  if (gate?.length !== 1 || isNeverRunIf(gate)) {
    return selectionSet;
  }
  const clauses = gate[0]!;
  if (new Set(clauses.map(clause => clause.equals)).size !== clauses.length) {
    return selectionSet;
  }
  return selectionSetOf(
    selectionSet.selections.map(sel => {
      if (
        sel.kind !== Kind.FIELD ||
        sel.name.value === '__typename' ||
        sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include')
      ) {
        return sel;
      }
      return {
        ...sel,
        directives: [...(sel.directives ?? []), ...directivesFromRunIfClauses(clauses)],
      };
    }),
  );
}
