import {
  Kind,
  type FieldNode,
  type InlineFragmentNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { QueryPlanBuildNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import {
  directivesIdentity,
  fieldArgsKey,
  fieldResponseKey,
  selectionIdentity,
} from './fetchKeys.js';
import { findMergeFieldConfig } from './requires.js';

/** @requires bridge field nodes for one client field on a merge target. */
export function requiresDepsForField(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  planCtx?: PlanCtx,
): FieldNode[] {
  if (fieldName === '__typename') {
    return [];
  }
  // No resolvable @key: do not emit @requires edges from
  // this subgraph (planner must enter a subgraph that can resolve the entity).
  if (keySelectionSetsForSubschema(stitchingInfo.mergedTypes[typeName], subschema).length === 0) {
    return [];
  }
  const mergeField = findMergeFieldConfig(stitchingInfo, subschema, typeName, fieldName, planCtx);
  if (!mergeField?.selectionSet && !mergeField?.computed) {
    return [];
  }
  return stitchingInfo.fieldNodesByField?.[typeName]?.[fieldName] ?? [];
}

export function selectionsCompatibleForUnion(a: SelectionSetNode, b: SelectionSetNode): boolean {
  const aFields = new Map<string, FieldNode>();
  const aInlines = new Map<string, InlineFragmentNode>();
  for (const sel of a.selections) {
    if (sel.kind === Kind.FIELD) {
      aFields.set(fieldResponseKey(sel), sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? '';
      const prior = aInlines.get(cond);
      if (prior && directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
        return false;
      }
      aInlines.set(cond, sel);
    }
  }
  for (const sel of b.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? '';
      const prior = aInlines.get(cond);
      if (prior && directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
        return false;
      }
      if (prior && !selectionsCompatibleForUnion(prior.selectionSet, sel.selectionSet)) {
        return false;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = fieldResponseKey(sel);
    const prior = aFields.get(key);
    if (!prior) {
      continue;
    }
    if (prior.name.value !== sel.name.value || fieldArgsKey(prior) !== fieldArgsKey(sel)) {
      return false;
    }
    if (directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
      return false;
    }
    if (prior.selectionSet && sel.selectionSet) {
      if (!selectionsCompatibleForUnion(prior.selectionSet, sel.selectionSet)) {
        return false;
      }
    } else if (prior.selectionSet || sel.selectionSet) {
      return false;
    }
  }
  return true;
}

export function unionSelectionSets(a: SelectionSetNode, b: SelectionSetNode): SelectionSetNode {
  const byKey = new Map<string, SelectionNode>();
  const add = (sel: SelectionNode) => {
    if (sel.kind === Kind.FIELD) {
      const key = `f:${fieldResponseKey(sel)}:${directivesIdentity(sel.directives)}`;
      const prior = byKey.get(key);
      if (!prior || prior.kind !== Kind.FIELD) {
        byKey.set(key, sel);
        return;
      }
      if (prior.selectionSet && sel.selectionSet) {
        byKey.set(key, {
          ...prior,
          selectionSet: unionSelectionSets(prior.selectionSet, sel.selectionSet),
        });
      }
      return;
    }
    byKey.set(selectionIdentity(sel), sel);
  };
  for (const sel of a.selections) {
    add(sel);
  }
  for (const sel of b.selections) {
    add(sel);
  }
  return { kind: Kind.SELECTION_SET, selections: [...byKey.values()] };
}

/**
 * Pick the Subschema whose merge.fields covers computed/@requires fields in
 * the unioned selection (same-name entry-point splits).
 */
export function resolveSubschemaForUnion(
  stitchingInfo: StitchingInfo,
  template: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
  selected: ReadonlySet<string>,
): Subschema {
  const typeName = template.entityTypeName!;
  const direct = template.subschema.merge?.[typeName]?.fields;
  for (const name of selected) {
    const f = direct?.[name];
    if (f?.selectionSet || f?.computed) {
      return template.subschema;
    }
  }
  for (const s of stitchingInfo.subschemaMap.values()) {
    if (template.subschema.name && s.name !== template.subschema.name) {
      continue;
    }
    const fields = s.merge?.[typeName]?.fields;
    if (!fields) {
      continue;
    }
    for (const name of selected) {
      const f = fields[name];
      if (f?.selectionSet || f?.computed) {
        return s;
      }
    }
  }
  return template.subschema;
}
