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

/**
 * Paths of several fetches, each listed once. Later passes compare path counts to
 * see if one fetch covers another, so a repeated path would hide a missing one.
 */
export function uniqueFlattenPaths(
  fetches: ReadonlyArray<Extract<PlanDraftNode, { kind: 'Fetch' }>>,
): PathSegment[][] {
  const byKey = new Map<string, PathSegment[]>();
  for (const fetch of fetches) {
    for (const path of fetchFlattenPaths(fetch)) {
      byKey.set(path.join('\0'), path);
    }
  }
  return [...byKey.values()];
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

/**
 * Entity dependency edges for path production, keys, and `@requires` only fire
 * when one flatten path equals the other or is a prefix of it. `@fromContext`
 * is checked separately because a provider can sit on a sibling path.
 */
export function entityPathsRelated(
  laterPaths: PathSegment[][],
  earlierPaths: PathSegment[][],
): boolean {
  if (laterPaths.length === 1 && earlierPaths.length === 1) {
    const later = laterPaths[0]!;
    const earlier = earlierPaths[0]!;
    return (
      pathsEqual(later, earlier) || pathIsPrefix(earlier, later) || pathIsPrefix(later, earlier)
    );
  }
  const laterRoots = new Set(laterPaths.map(path => path[0]));
  if (!earlierPaths.some(path => laterRoots.has(path[0]))) {
    return false;
  }
  for (const later of laterPaths) {
    for (const earlier of earlierPaths) {
      if (
        pathsEqual(later, earlier) ||
        pathIsPrefix(earlier, later) ||
        pathIsPrefix(later, earlier)
      ) {
        return true;
      }
    }
  }
  return false;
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
