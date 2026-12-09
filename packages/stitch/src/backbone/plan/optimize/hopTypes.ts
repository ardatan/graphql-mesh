import type { StitchPlanNode } from '../../types.js';

export type BatchLoc = {
  seqIdx: number;
  /** Index in the flattened sequence (Parallel wrapper or Fetch). */
  pos: number;
  /** When set, Fetch lives inside seq[pos] Parallel at this index. */
  parallelIdx?: number;
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>;
};

export type EntityFetchHop = Extract<StitchPlanNode, { kind: 'Fetch' }> & {
  entityTypeName: string;
};

export type FoldableEntityHop = EntityFetchHop | Extract<StitchPlanNode, { kind: 'BatchFetch' }>;

export type ExecutableHop =
  | Extract<StitchPlanNode, { kind: 'Fetch' }>
  | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
  | Extract<StitchPlanNode, { kind: 'Island' }>;
