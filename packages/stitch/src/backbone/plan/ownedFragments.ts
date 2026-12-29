import {
  Kind,
  type FragmentDefinitionNode,
  type FragmentSpreadNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { providesSelectionKey } from './provides.js';
import type { PlanCtx } from './resolveTo/deps.js';

type OwnedFragmentState = {
  subschemaIds: WeakMap<Subschema, number>;
  nextSubschema: number;
  nextName: number;
  /** Filtered fragment name, or null when the subgraph owns none of its fields. */
  memo: Map<string, string | null>;
};

function stateOf(planCtx: PlanCtx): OwnedFragmentState {
  const existing = planCtx.ownedFragments;
  if (existing) {
    return existing;
  }
  const created: OwnedFragmentState = {
    subschemaIds: new WeakMap(),
    nextSubschema: 0,
    nextName: 0,
    memo: new Map(),
  };
  planCtx.ownedFragments = created;
  return created;
}

function rememberFragment(planCtx: PlanCtx, fragment: FragmentDefinitionNode): void {
  planCtx.fragments[fragment.name.value] = fragment;
  if (planCtx.executeFragments && planCtx.executeFragments !== planCtx.fragments) {
    planCtx.executeFragments[fragment.name.value] = fragment;
  }
}

/**
 * Keep a named fragment as a spread, and point that spread at a definition that
 * already passed the same ownership checks as the fields around it.
 *
 * Expanding every spread turns a chain that spreads the next fragment twice into
 * a tree with one copy per path. Filtering each fragment once keeps the request
 * linear, and later passes still see only the fields this subgraph returns.
 */
export function ownedFragmentSpread(
  spread: FragmentSpreadNode,
  subschema: Subschema,
  parentTypeName: string,
  planCtx: PlanCtx,
  path: readonly string[],
  provided: SelectionSetNode | undefined,
  filter: (selectionSet: SelectionSetNode, typeName: string) => SelectionSetNode,
): FragmentSpreadNode | null {
  const fragment = planCtx.fragments[spread.name.value];
  if (!fragment) {
    return spread;
  }
  const state = stateOf(planCtx);
  let subschemaId = state.subschemaIds.get(subschema);
  if (subschemaId == null) {
    subschemaId = state.nextSubschema++;
    state.subschemaIds.set(subschema, subschemaId);
  }
  const typeName = fragment.typeCondition.name.value;
  const key = [
    spread.name.value,
    subschemaId,
    parentTypeName,
    typeName,
    path.join('\0'),
    providesSelectionKey(provided, planCtx.schema),
  ].join('\u0001');
  const cached = state.memo.get(key);
  if (cached !== undefined) {
    return cached == null ? null : { ...spread, name: { kind: Kind.NAME, value: cached } };
  }
  // Mark the fragment before filtering it, so a cycle does not recurse forever.
  let name = `_stitchOwn${state.nextName++}`;
  while (planCtx.fragments[name] != null) {
    name = `_stitchOwn${state.nextName++}`;
  }
  state.memo.set(key, name);
  const selectionSet = filter(fragment.selectionSet, typeName);
  if (!selectionSet.selections.length) {
    state.memo.set(key, null);
    return null;
  }
  rememberFragment(planCtx, {
    ...fragment,
    name: { kind: Kind.NAME, value: name },
    selectionSet,
  });
  return { ...spread, name: { kind: Kind.NAME, value: name } };
}
