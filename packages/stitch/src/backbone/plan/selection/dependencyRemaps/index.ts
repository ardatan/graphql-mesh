import type { SelectionSetNode } from 'graphql';
import { andRunIf } from '../../../runIf.js';
import type { PathSegment, PlanDraftNode, StitchScopedDependencyRemaps } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import type { Remaps } from './decide.js';
import type { Gate } from './gates.js';
import { fieldNamesIn, globalRemaps, remapsOnPath, scopedRemaps } from './onPath.js';
import { producersOf, type Producer } from './producers.js';
import { nodeScope, type Guards } from './scopes.js';

function withRemaps<T extends object>(
  node: T,
  guards: Guards,
  gate: Gate,
  planCtx: PlanCtx,
  producers: Producer[],
  typeName: string,
  selectionSet: SelectionSetNode,
  paths: PathSegment[][],
): T {
  const fieldNames = fieldNamesIn(selectionSet);
  let stamped: {
    dependencyRemaps?: Remaps;
    dependencyRemapsByScope?: StitchScopedDependencyRemaps[];
  };
  if (!paths.length) {
    const dependencyRemaps = globalRemaps(planCtx, typeName, fieldNames);
    if (!dependencyRemaps) {
      return node;
    }
    stamped = { dependencyRemaps };
  } else {
    const unique = [...new Map(paths.map(path => [path.join('.'), path])).values()];
    const byPath = unique.map(path => {
      const consumer = nodeScope(guards, path.length, typeName, planCtx.schema);
      return [
        path,
        remapsOnPath(planCtx, producers, typeName, selectionSet, path, consumer, gate),
      ] as const;
    });
    const all = byPath.flatMap(([, entries]) => entries);
    if (!all.some(({ remaps }) => Object.keys(remaps).length)) {
      return node;
    }
    const first = JSON.stringify(all[0]!.remaps);
    stamped = all.every(({ remaps }) => JSON.stringify(remaps) === first)
      ? { dependencyRemaps: all[0]!.remaps }
      : {
          dependencyRemapsByScope: byPath.flatMap(([path, entries]) => scopedRemaps(path, entries)),
        };
  }
  return {
    ...node,
    ...stamped,
    reuseSelection: undefined,
    prefetchDependsOn: undefined,
    prefetchFlattenPaths: undefined,
  };
}

/**
 * Let the merge callbacks of an entity fetch read requirements that were fetched under an
 * isolated alias by the names they expect. The alias can differ by response path and by the
 * types along that path, because each producer chose its own. Reuse compares unmapped keys,
 * so such fetches skip it.
 */
export function stampDependencyRemaps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (!planCtx.resolveToRssRemaps.size) {
    return root;
  }
  const producers = producersOf(root, planCtx.schema);
  const stamp = (node: PlanDraftNode): PlanDraftNode => {
    switch (node.kind) {
      case 'Sequence':
      case 'Parallel':
        return { kind: node.kind, nodes: node.nodes.map(stamp) };
      case 'Condition':
        return {
          ...node,
          ifClause: node.ifClause ? stamp(node.ifClause) : undefined,
          elseClause: node.elseClause ? stamp(node.elseClause) : undefined,
        };
      case 'Fetch': {
        const next = node.continue ? { ...node, continue: stamp(node.continue) } : node;
        return node.entityTypeName && !node.resolveToWrite
          ? withRemaps(
              next,
              node,
              node.runIf,
              planCtx,
              producers,
              node.entityTypeName,
              node.selectionSet,
              node.flattenPaths ?? [],
            )
          : next;
      }
      case 'BatchFetch':
        return {
          ...node,
          aliases: node.aliases.map(alias =>
            withRemaps(
              alias,
              node,
              andRunIf(node.runIf, alias.runIf),
              planCtx,
              producers,
              alias.entityTypeName,
              alias.selectionSet,
              alias.flattenPaths,
            ),
          ),
          continue: node.continue ? stamp(node.continue) : undefined,
        };
      case 'Island':
      case 'Subscription':
        return node.continue ? { ...node, continue: stamp(node.continue) } : node;
      default:
        return node;
    }
  };
  return stamp(root);
}
