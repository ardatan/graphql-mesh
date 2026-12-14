import type { ProjectionCollectedField, ProjectionObjectPlan, ProjectionSel } from './types.js';

/** Merge two object projection selections (overlapping fragment contributions). */
export function mergeObjectPlans(
  a: ProjectionObjectPlan | undefined,
  b: ProjectionObjectPlan | undefined,
): ProjectionObjectPlan | undefined {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  return {
    typeName: a.typeName,
    objectType: a.objectType ?? b.objectType,
    selections: [...a.selections, ...b.selections],
    // Combined contributions may introduce gates / extra fields.
    stable: false,
    fields: undefined,
  };
}

function mergeChildrenByType(
  a?: Record<string, ProjectionObjectPlan>,
  b?: Record<string, ProjectionObjectPlan>,
): Record<string, ProjectionObjectPlan> | undefined {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  const out: Record<string, ProjectionObjectPlan> = Object.create(null);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const merged = mergeObjectPlans(a[key], b[key]);
    if (merged) {
      out[key] = merged;
    }
  }
  return out;
}

/** Fold a new field selection into an existing collected field (CollectFields merge). */
export function mergeIntoCollectedField(
  existing: ProjectionCollectedField,
  sel: Extract<ProjectionSel, { kind: 'field' }>,
): void {
  existing.fieldNodes.push(sel.fieldNode);
  existing.childrenByType = mergeChildrenByType(existing.childrenByType, sel.childrenByType);
  existing.abstractChildren = mergeObjectPlans(existing.abstractChildren, sel.abstractChildren);
}
