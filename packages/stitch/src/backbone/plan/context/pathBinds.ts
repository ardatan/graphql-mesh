import type { FragmentDefinitionNode, OperationDefinitionNode } from 'graphql';
import { bindContextSelectionPathForFlattenPath } from '../../contextArguments.js';
import type { PathSegment, StitchContextPathSegment, QueryPlanBuildNode } from '../../types.js';
import { stampFragments, stampOperation, type PlanCtx } from '../resolveTo/deps.js';

/** Bitmask tables stay small. Wider context nodes keep the runtime bind. */
const MAX_CONTEXT_ARGS = 8;

function maxProviderDepth(path: PathSegment[], parentDepths: readonly number[]): number {
  let max = path.length;
  for (const depth of parentDepths) {
    if (depth > max) {
      max = depth;
    }
  }
  return max;
}

function stampFetchPathBinds(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  const contextArguments = node.contextArguments;
  const flattenPaths = node.flattenPaths;
  if (
    contextArguments == null ||
    contextArguments.length === 0 ||
    contextArguments.length > MAX_CONTEXT_ARGS ||
    flattenPaths == null ||
    flattenPaths.length === 0
  ) {
    return node.contextPathBinds == null ? node : { ...node, contextPathBinds: undefined };
  }

  const argCount = contextArguments.length;
  const maskCount = 1 << argCount;
  const parentDepths = contextArguments.map(contextArgument => contextArgument.parentDepth);
  const paths = flattenPaths.map(path => {
    const depthLimit = maxProviderDepth(path, parentDepths);
    const byDepth: Array<Array<Array<StitchContextPathSegment[] | null>>> = [];
    for (let depth = 0; depth <= depthLimit; depth++) {
      const masks: Array<Array<StitchContextPathSegment[] | null>> = [];
      for (let mask = 1; mask < maskCount; mask++) {
        const allocated = new Set<string>();
        const bound: Array<StitchContextPathSegment[] | null> = new Array(argCount).fill(null);
        for (let argIndex = 0; argIndex < argCount; argIndex++) {
          if ((mask & (1 << argIndex)) === 0) {
            continue;
          }
          const contextArgument = contextArguments[argIndex]!;
          bound[argIndex] = bindContextSelectionPathForFlattenPath(
            contextArgument.selectionPath,
            path,
            depth,
            operation,
            fragments,
            allocated,
          );
        }
        masks[mask] = bound;
      }
      byDepth[depth] = masks;
    }
    return { byDepth };
  });

  return { ...node, contextPathBinds: { paths } };
}

/**
 * Bind context bridge paths for every flatten path and provider depth.
 * Depth itself stays runtime because the nearest provider depends on `__typename`.
 */
export function stampContextPathBinds(root: QueryPlanBuildNode, planCtx: PlanCtx): QueryPlanBuildNode {
  const operation = stampOperation(planCtx);
  const fragments = stampFragments(planCtx);
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampContextPathBinds(node, planCtx)),
    };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause
        ? stampContextPathBinds(root.ifClause, planCtx)
        : undefined,
      elseClause: root.elseClause
        ? stampContextPathBinds(root.elseClause, planCtx)
        : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'SubscriptionNode') {
    return root.continue
      ? { ...root, continue: stampContextPathBinds(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'FetchNode') {
    const stamped =
      root.contextArguments?.length && root.entityTypeName
        ? stampFetchPathBinds(root, operation, fragments)
        : root;
    return stamped.continue
      ? { ...stamped, continue: stampContextPathBinds(stamped.continue, planCtx) }
      : stamped;
  }
  if (root.kind === 'BatchFetchNode' && root.continue) {
    return { ...root, continue: stampContextPathBinds(root.continue, planCtx) };
  }
  return root;
}
