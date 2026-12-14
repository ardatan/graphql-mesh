import type { FieldNode } from 'graphql';
import type { QueryPlanBuildNode } from '../../types.js';
import { fieldNodeWithRunIfOccurrenceGates } from './gatedWrapMerge.js';

/**
 * Re-attach a single-AND-group Fetch `runIf` onto nested client selections as
 * gated inline fragments before coalesce merge (keeps OR on the Fetch for the
 * shared subgraph call).
 */
export function clientFieldWithOccurrenceRunIfGates(
  fetch: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): FieldNode {
  return fieldNodeWithRunIfOccurrenceGates(fetch.resolveToWrite!.clientFieldNode, fetch.runIf);
}

/**
 * Same occurrence-gate rewrite for BatchFetch `resolveToBatch` client fields.
 */
export function batchClientWithOccurrenceRunIfGates(
  batch: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>,
): FieldNode {
  return fieldNodeWithRunIfOccurrenceGates(batch.resolveToBatch!.clientFieldNode, batch.runIf);
}
