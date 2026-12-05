import type { FieldNode } from 'graphql';
import { getVariableValues } from '@graphql-tools/delegate';
import { fieldSelectionCovers } from '../../plan/selectionCovers.js';
import { ensureVariableValue, evaluateRunIf } from '../../runIf.js';
import type { BackboneExecutionContext, PathSegment, StitchPlanNode } from '../../types.js';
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
 * Selection the concrete hop actually delegates. Prefer the planned root
 * field / batch root field (honors `sourceSelectionSet`) over the client AST
 * so coverage cannot claim fields the remote request never asks for.
 */
function delegatedCoverageSource(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' | 'BatchFetch' }>,
): FieldNode | undefined {
  if (hop.kind === 'Fetch') {
    return hop.rootField ?? hop.resolveToWrite?.clientFieldNode;
  }
  return hop.resolveToBatch?.rootField ?? hop.resolveToBatch?.clientFieldNode;
}

/**
 * True when the plan includes an *active* resolveToWrite / resolveToBatch hop
 * for `responseKey` whose parentTypeName is exactly `concreteTypeName`, and
 * (when `abstractClientField` is provided) whose delegated selection covers the
 * abstract hop's selection. Partial-overlap guards can leave both hops in the
 * plan; suppression must not drop abstract fields the concrete hop does not
 * request.
 */
export function planHasActiveConcreteResolveToWrite(
  ctx: BackboneExecutionContext,
  concreteTypeName: string | undefined,
  responseKey: string,
  abstractFlattenPath: PathSegment[],
  ancestors?: readonly object[],
  abstractClientField?: FieldNode,
): boolean {
  const planRoot = ctx.planRoot;
  if (!planRoot || !concreteTypeName) {
    return false;
  }
  const variableValues = getVariableValues(ctx.variableValues);
  const stack: StitchPlanNode[] = [planRoot];
  while (stack.length) {
    const n = stack.pop()!;
    if (
      n.kind === 'Fetch' &&
      n.resolveToWrite?.responseKey === responseKey &&
      n.parentTypeName === concreteTypeName &&
      parentMatchesTypeGuard({ __typename: concreteTypeName }, n.parentTypeGuard, ctx.schema) &&
      (ancestors == null ||
        ancestorsMatchTypeGuards(ancestors, n.ancestorTypeGuards, ctx.schema)) &&
      evaluateRunIf(n.runIf, ctx.variableValues, ctx.variableDefaults) &&
      resolveToWriteFlattenPathsOverlap(n.flattenPaths, abstractFlattenPath) &&
      fieldSelectionCovers(delegatedCoverageSource(n), abstractClientField, variableValues)
    ) {
      return true;
    }
    if (
      n.kind === 'BatchFetch' &&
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
      fieldSelectionCovers(delegatedCoverageSource(n), abstractClientField, variableValues)
    ) {
      return true;
    }
    if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      for (const c of n.nodes) {
        stack.push(c);
      }
    } else if (n.kind === 'Condition') {
      const value = ensureVariableValue(ctx.variableValues, n.condition, ctx.variableDefaults);
      const taken = value === true ? n.ifClause : n.elseClause;
      if (taken) {
        stack.push(taken);
      }
    } else if ('continue' in n && n.continue) {
      stack.push(n.continue);
    }
  }
  return false;
}
