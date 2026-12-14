import { getVariableValues } from '@graphql-tools/delegate';
import { evaluateRunIf } from '../../runIf.js';
import type { BackboneExecutionContext, PathSegment, StitchCoverageNode } from '../../types.js';
import { coverageSelectionCovers } from '../coverage.js';
import { ancestorsMatchTypeGuards, parentMatchesTypeGuard } from '../typeGuards.js';

/** Plan flattenPaths share the same parent location as `abstractPath`. */
function resolveToWriteFlattenPathsOverlap(
  concretePaths: PathSegment[][] | undefined,
  abstractPath: PathSegment[],
): boolean {
  if (!concretePaths?.length) {
    return abstractPath.length === 0;
  }
  for (const cp of concretePaths) {
    if (cp.length === abstractPath.length && cp.every((seg, i) => seg === abstractPath[i])) {
      return true;
    }
  }
  return false;
}

/**
 * True when the plan includes an *active* resolveToWrite / resolveToBatch node
 * for `responseKey` whose parentTypeName is exactly `concreteTypeName`, and
 * whose delegated coverage tree covers the abstract node's needed tree.
 * Partial-overlap guards can leave both nodes in the plan; suppression must not
 * drop abstract fields the concrete node does not request.
 */
export function planHasActiveConcreteResolveToWrite(
  ctx: BackboneExecutionContext,
  concreteTypeName: string | undefined,
  responseKey: string,
  abstractFlattenPath: PathSegment[],
  ancestors?: readonly object[],
  neededCoverage?: readonly StitchCoverageNode[],
): boolean {
  const concreteNodes = ctx.concreteNodes;
  if (!concreteNodes?.length || !concreteTypeName) {
    return false;
  }
  const variableValues = getVariableValues(ctx.variableValues);
  for (const n of concreteNodes) {
    if (
      n.kind === 'FetchNode' &&
      n.resolveToWrite?.responseKey === responseKey &&
      n.parentTypeName === concreteTypeName &&
      parentMatchesTypeGuard({ __typename: concreteTypeName }, n.parentTypeGuard, ctx.schema) &&
      (ancestors == null ||
        ancestorsMatchTypeGuards(ancestors, n.ancestorTypeGuards, ctx.schema)) &&
      evaluateRunIf(n.runIf, ctx.variableValues, ctx.variableDefaults) &&
      resolveToWriteFlattenPathsOverlap(n.flattenPaths, abstractFlattenPath) &&
      coverageSelectionCovers(n.delegatedCoverage, neededCoverage, variableValues)
    ) {
      return true;
    }
    if (
      n.kind === 'BatchFetchNode' &&
      n.resolveToBatch?.responseKey === responseKey &&
      n.resolveToBatch.parentTypeName === concreteTypeName &&
      parentMatchesTypeGuard({ __typename: concreteTypeName }, n.parentTypeGuard, ctx.schema) &&
      (ancestors == null ||
        ancestorsMatchTypeGuards(ancestors, n.ancestorTypeGuards, ctx.schema)) &&
      evaluateRunIf(n.runIf, ctx.variableValues, ctx.variableDefaults) &&
      resolveToWriteFlattenPathsOverlap(
        n.aliases.flatMap(a => a.flattenPaths),
        abstractFlattenPath,
      ) &&
      coverageSelectionCovers(n.delegatedCoverage, neededCoverage, variableValues)
    ) {
      return true;
    }
  }
  return false;
}
