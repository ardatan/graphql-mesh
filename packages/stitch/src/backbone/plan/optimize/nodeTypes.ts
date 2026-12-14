import type { PlanDraftNode } from '../../types.js';

export type BatchLoc = {
  seqIdx: number;
  /** Index in the flattened sequence (Parallel wrapper or Fetch). */
  pos: number;
  /** When set, Fetch lives inside seq[pos] Parallel at this index. */
  parallelIdx?: number;
  fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>;
};

export type EntityFetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }> & {
  entityTypeName: string;
};

export type FoldableEntityNode = EntityFetchNode | Extract<PlanDraftNode, { kind: 'BatchFetch' }>;

export type ExecutableNode =
  | Extract<PlanDraftNode, { kind: 'Fetch' }>
  | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
  | Extract<PlanDraftNode, { kind: 'Island' }>;
