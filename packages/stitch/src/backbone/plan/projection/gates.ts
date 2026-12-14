import { Kind, type DirectiveNode, type SelectionNode } from 'graphql';
import { andRunIf, asRunIfDnf, neverRunIf } from '../../runIf.js';
import type { StitchRunIf, StitchRunIfClause } from '../../types.js';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';

/**
 * `@skip`/`@include` on a selection → runIf DNF, `'omit'` for literal false,
 * or `undefined` when always included.
 */
export function gateFromDirectives(
  directives: readonly DirectiveNode[] | undefined,
): StitchRunIf | 'omit' | undefined {
  if (isUnconditionallyOmittedByDirectives(directives)) {
    return 'omit';
  }
  const clauses: StitchRunIfClause[] = [];
  for (const dir of directives ?? []) {
    if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
      continue;
    }
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (arg?.value.kind === Kind.BOOLEAN) {
      // Literals other than omit-cases are always / never; omit already handled.
      const ifVal = arg.value.value;
      if (dir.name.value === 'skip' && !ifVal) {
        continue;
      }
      if (dir.name.value === 'include' && ifVal) {
        continue;
      }
      return 'omit';
    }
    if (arg?.value.kind !== Kind.VARIABLE) {
      continue;
    }
    clauses.push({
      variable: arg.value.name.value,
      equals: dir.name.value === 'include',
    });
  }
  if (!clauses.length) {
    return undefined;
  }
  return [clauses];
}

/** AND two gates; `'omit'` dominates. */
export function andGates(
  a: StitchRunIf | 'omit' | undefined,
  b: StitchRunIf | 'omit' | undefined,
): StitchRunIf | 'omit' | undefined {
  if (a === 'omit' || b === 'omit') {
    return 'omit';
  }
  if (a == null) {
    return b;
  }
  if (b == null) {
    return a;
  }
  const combined = andRunIf(a, b);
  return combined == null || (Array.isArray(combined) && combined.length === 0)
    ? neverRunIf()
    : combined;
}

/** True when any selection under `sels` carries a variable `@skip`/`@include`. */
export function selectionsHaveVariableSkipInclude(sels: readonly SelectionNode[]): boolean {
  for (const sel of sels) {
    if (directivesHaveVariableSkipInclude(sel.directives)) {
      return true;
    }
    if (sel.kind === Kind.FIELD && sel.selectionSet) {
      if (selectionsHaveVariableSkipInclude(sel.selectionSet.selections)) {
        return true;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (selectionsHaveVariableSkipInclude(sel.selectionSet.selections)) {
        return true;
      }
    }
  }
  return false;
}

function directivesHaveVariableSkipInclude(
  directives: readonly DirectiveNode[] | undefined,
): boolean {
  for (const dir of directives ?? []) {
    if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
      continue;
    }
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (arg?.value.kind === Kind.VARIABLE) {
      return true;
    }
  }
  return false;
}

/** Collapse `undefined` / empty to always; keep omit as never for stable collect. */
export function gateOrAlways(gate: StitchRunIf | 'omit' | undefined): StitchRunIf | undefined {
  if (gate === 'omit') {
    return neverRunIf();
  }
  return asRunIfDnf(gate);
}

/** Drop `'omit'` / `undefined` so sel.gate is only a runnable DNF. */
export function asSelGate(gate: StitchRunIf | 'omit' | undefined): StitchRunIf | undefined {
  if (gate === undefined || gate === 'omit') {
    return undefined;
  }
  return gate;
}
