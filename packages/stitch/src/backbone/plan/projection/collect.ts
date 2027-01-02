import { evaluateRunIf } from '../../runIf.js';
import type { QueryPlanVariableCoercers } from '../variableCoercers.js';
import { mergeIntoCollectedField } from './mergeFields.js';
import type { ProjectionCollectedField, ProjectionObjectPlan, ProjectionSel } from './types.js';

function collectedFromField(
  sel: Extract<ProjectionSel, { kind: 'field' }>,
): ProjectionCollectedField {
  return {
    responseKey: sel.responseKey,
    sourceKey: sel.sourceKey,
    fieldName: sel.fieldName,
    fieldNodes: [sel.fieldNode],
    meta: sel.meta,
    childrenByType: sel.childrenByType,
    abstractChildren: sel.abstractChildren,
  };
}

/**
 * Flatten a stable (no variable gates) selection execution into CollectFields
 * order, respecting fragment visit-once.
 */
export function collectStableFields(selections: ProjectionSel[]): ProjectionCollectedField[] {
  const fields = new Map<string, ProjectionCollectedField>();
  const visited = new Set<string>();
  const walk = (sels: readonly ProjectionSel[]) => {
    for (const sel of sels) {
      if (sel.kind === 'fragment') {
        if (sel.fragName) {
          if (visited.has(sel.fragName)) {
            continue;
          }
          visited.add(sel.fragName);
        }
        walk(sel.selections);
        continue;
      }
      const existing = fields.get(sel.responseKey);
      if (existing) {
        mergeIntoCollectedField(existing, sel);
        continue;
      }
      fields.set(sel.responseKey, collectedFromField(sel));
    }
  };
  walk(selections);
  return [...fields.values()];
}

/**
 * Runtime CollectFields-equivalent over a projection execution. Evaluates
 * skip/include gates with the execute variable bag (no getDirectiveValues).
 */
export function collectProjectionFields(
  plan: ProjectionObjectPlan,
  variableValues: Record<string, any>,
  variableCoercers?: QueryPlanVariableCoercers,
  /**
   * Optional abstract-arm filter: when set, fragment sels with
   * `abstractTypeCondition` must pass this predicate.
   */
  abstractArmOk?: (typeCondition: string) => boolean,
): ProjectionCollectedField[] {
  if (plan.stable && plan.fields && !abstractArmOk) {
    return plan.fields;
  }
  const fields = new Map<string, ProjectionCollectedField>();
  const visited = new Set<string>();
  const walk = (sels: readonly ProjectionSel[]) => {
    for (const sel of sels) {
      if (sel.gate != null && !evaluateRunIf(sel.gate, variableValues, variableCoercers)) {
        continue;
      }
      if (sel.kind === 'fragment') {
        if (sel.abstractTypeCondition != null && abstractArmOk) {
          if (!abstractArmOk(sel.abstractTypeCondition)) {
            continue;
          }
        }
        if (sel.fragName) {
          if (visited.has(sel.fragName)) {
            continue;
          }
          visited.add(sel.fragName);
        }
        walk(sel.selections);
        continue;
      }
      const existing = fields.get(sel.responseKey);
      if (existing) {
        mergeIntoCollectedField(existing, sel);
        continue;
      }
      fields.set(sel.responseKey, collectedFromField(sel));
    }
  };
  walk(plan.selections);
  return [...fields.values()];
}
