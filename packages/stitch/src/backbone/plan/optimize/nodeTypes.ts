import type { QueryPlanBuildNode } from '../../types.js';

export type BatchLoc = {
  seqIdx: number;
  /** Index in the flattened sequence (Parallel wrapper or Fetch). */
  pos: number;
  /** When set, Fetch lives inside seq[pos] Parallel at this index. */
  parallelIdx?: number;
  fetch: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>;
};

export type EntityFetchNode = Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> & {
  entityTypeName: string;
};

export type FoldableEntityNode =
  EntityFetchNode | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>;

export type ExecutableNode =
  | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>;
