import type { QueryPlanBuildNode } from '../../types.js';

export type BatchLoc = {
  seqIdx: number;
  /** Index in the flattened sequence (Parallel wrapper or Fetch). */
  pos: number;
  /** When set, Fetch lives inside seq[pos] Parallel at this index. */
  parallelIdx?: number;
  fetch: Extract<QueryPlanBuildNode, { kind: 'Fetch' }>;
};

export type EntityFetchNode = Extract<QueryPlanBuildNode, { kind: 'Fetch' }> & {
  entityTypeName: string;
};

export type FoldableEntityNode =
  EntityFetchNode | Extract<QueryPlanBuildNode, { kind: 'BatchFetch' }>;

export type ExecutableNode =
  | Extract<QueryPlanBuildNode, { kind: 'Fetch' }>
  | Extract<QueryPlanBuildNode, { kind: 'BatchFetch' }>
  | Extract<QueryPlanBuildNode, { kind: 'Island' }>;
