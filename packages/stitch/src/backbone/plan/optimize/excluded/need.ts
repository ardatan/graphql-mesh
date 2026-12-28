import type { StitchRunIf, StitchRunIfClause } from '../../../types.js';

/** When a fetch is needed: an OR of AND groups. No group means never. */
export type Need = StitchRunIf | 'always';

/** Beyond this many groups a condition costs more than it can save. */
const MAX_GROUPS = 16;

/** True when `group` holds whenever `other` holds. */
function weaker(group: readonly StitchRunIfClause[], other: readonly StitchRunIfClause[]): boolean {
  return group.every(c => other.some(o => o.variable === c.variable && o.equals === c.equals));
}

/** Drop groups and clauses that do not change the result, so equal conditions look equal. */
function simplify(groups: StitchRunIf): Need {
  let out = groups;
  for (let changed = true; changed;) {
    changed = false;
    out = out.filter(
      (group, i) =>
        !out.some(
          (other, j) => i !== j && weaker(other, group) && (!weaker(group, other) || j < i),
        ),
    );
    // `(a and b) or (not a)` is `b or (not a)`.
    outer: for (const [i, group] of out.entries()) {
      for (const clause of group) {
        const rest = group.filter(c => c !== clause);
        const opposite = [...rest, { variable: clause.variable, equals: !clause.equals }];
        if (out.some((other, j) => i !== j && weaker(other, opposite))) {
          out = out.with(i, rest);
          changed = true;
          break outer;
        }
      }
    }
  }
  return out.length > MAX_GROUPS || out.some(group => !group.length) ? 'always' : out;
}

export function either(a: Need, b: Need): Need {
  if (a === 'always' || b === 'always') {
    return 'always';
  }
  return simplify([...a, ...b]);
}

/** True when `b` holds whenever `a` holds. */
export function implies(a: StitchRunIf, b: StitchRunIf): boolean {
  return a.every(group => b.some(other => weaker(other, group)));
}

export function sameNeed(a: Need, b: Need): boolean {
  if (a === 'always' || b === 'always') {
    return a === b;
  }
  return implies(a, b) && implies(b, a);
}
