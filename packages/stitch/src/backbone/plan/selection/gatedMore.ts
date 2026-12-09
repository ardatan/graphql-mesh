import type { FieldNode } from 'graphql';
import type { StitchPlanNode } from '../../types.js';
import { wrapSelectionsWithGateDirectives } from './mergeKeyInject.js';
import { directivesFromRunIfClauses } from './runIfGates.js';

/**
 * Like `planLocalFieldIslands`, but walks original selections so inline /
 * named fragment type conditions are preserved. Needed when a local Island
 * returns an abstract type (e.g. Query.node → Node) and gateway-local link
 * fields live on concrete implementors (`Properties_Property.bookings`).
 * `flattenToFieldNodes` drops those conditions and planning against the
 * interface/union never sees the concrete locals.
 */

export function clientFieldWithOccurrenceRunIfGates(
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): FieldNode {
  const fn = fetch.resolveToWrite!.clientFieldNode;
  const runIf = fetch.runIf;
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}

export function batchClientWithOccurrenceRunIfGates(
  batch: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
): FieldNode {
  const fn = batch.resolveToBatch!.clientFieldNode;
  const runIf = batch.runIf;
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}
