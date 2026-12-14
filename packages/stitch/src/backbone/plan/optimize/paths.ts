import type { PathSegment, PlanDraftNode } from '../../types.js';

export function pathsHaveNesting(paths: PathSegment[][]): boolean {
  for (let i = 0; i < paths.length; i++) {
    for (let j = 0; j < paths.length; j++) {
      if (i !== j && pathIsPrefix(paths[i]!, paths[j]!)) {
        return true;
      }
    }
  }
  return false;
}

export function pathsEqual(a: PathSegment[], b: PathSegment[]): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i]);
}

export function fetchFlattenPaths(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
): PathSegment[][] {
  if (!node.flattenPaths?.length) {
    return [];
  }
  return node.flattenPaths.map(p => [...p]);
}

export function islandFlattenPaths(
  node: Extract<PlanDraftNode, { kind: 'Island' }>,
): PathSegment[][] {
  if (!node.flattenPaths?.length) {
    return [];
  }
  return node.flattenPaths.map(p => [...p]);
}

export function pathIsPrefix(shorter: PathSegment[], longer: PathSegment[]): boolean {
  if (shorter.length >= longer.length) {
    return false;
  }
  return shorter.every((seg, i) => seg === longer[i]);
}

export function flattenSequenceNodes(node: PlanDraftNode): PlanDraftNode[] {
  if (node.kind === 'Sequence') {
    return node.nodes.flatMap(flattenSequenceNodes);
  }
  return [node];
}

export function toSeqOrSingle(nodes: PlanDraftNode[]): PlanDraftNode {
  if (nodes.length === 1) {
    return nodes[0]!;
  }
  return { kind: 'Sequence', nodes };
}

export function toParOrSingle(nodes: PlanDraftNode[]): PlanDraftNode {
  if (nodes.length === 1) {
    return nodes[0]!;
  }
  return { kind: 'Parallel', nodes };
}
