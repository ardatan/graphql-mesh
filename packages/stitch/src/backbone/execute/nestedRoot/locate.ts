import type { DocumentNode, FieldNode } from 'graphql';
import type { QueryPlan } from '../../types.js';

/** Finds the documents that load the field at `path`, which has no list indices. */
export function findNestedRoots(
  getPlan: (document: DocumentNode) => QueryPlan | undefined,
  document: DocumentNode,
  path: readonly string[],
  fieldNodes: readonly FieldNode[],
): DocumentNode[] {
  let plan = getPlan(document);
  const serial = plan?.serialOperations?.find(({ responseKey }) => responseKey === path[0]);
  if (serial != null) {
    plan = getPlan(serial.document);
  }
  return (plan?.nestedRoots?.operations ?? []).flatMap(operation => {
    const depth = operation.path.length;
    const responseKey = path[depth];
    if (
      responseKey == null ||
      !operation.responseKeys.has(responseKey) ||
      operation.path.some((segment, index) => segment !== path[index])
    ) {
      return [];
    }
    if (path.length === depth + 1) {
      return fieldNodes.some(fieldNode => operation.fields.has(fieldNode))
        ? [operation.document]
        : [];
    }
    return findNestedRoots(getPlan, operation.document, path.slice(depth), fieldNodes);
  });
}
