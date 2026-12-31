import { collectExecutableNodes } from '../../planDependencies.js';
import { mergeKeyResponseName } from '../../stitchKeyAlias.js';
import type { PlanDraftNode, StitchBatchAlias } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collectMergeKeyResponseNames } from '../selection/mergeKeys.js';
import { collectRequiresDeps } from './dependsOnCore.js';

type HopNode = Extract<PlanDraftNode, { kind: 'Fetch' | 'BatchFetch' }>;

function depsKey(deps: readonly string[] | undefined): string {
  if (!deps?.length) {
    return '';
  }
  return deps.length === 1 ? deps[0]! : [...deps].sort().join('\0');
}

function planDepth(root: PlanDraftNode): number {
  const nodes: HopNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, HopNode>();
  for (const node of nodes) {
    if (node.id) {
      byId.set(node.id, node);
    }
    for (const id of node.completesIds ?? []) {
      byId.set(id, node);
    }
  }
  const memo = new Map<string, number>();
  const depthOf = (id: string, stack: Set<string>): number => {
    const cached = memo.get(id);
    if (cached != null) {
      return cached;
    }
    const node = byId.get(id);
    if (!node || stack.has(id)) {
      return 0;
    }
    stack.add(id);
    let depth = 1;
    for (const dep of node.dependsOn ?? []) {
      depth = Math.max(depth, 1 + depthOf(dep, stack));
    }
    stack.delete(id);
    memo.set(id, depth);
    return depth;
  };
  let depth = 0;
  for (const node of nodes) {
    if (node.id) {
      depth = Math.max(depth, depthOf(node.id, new Set()));
    }
  }
  return depth;
}

function hopCount(root: PlanDraftNode): number {
  const nodes: HopNode[] = [];
  collectExecutableNodes(root, nodes, {});
  return nodes.length;
}

function partsFromAliases(
  node: Extract<PlanDraftNode, { kind: 'BatchFetch' }>,
  groups: StitchBatchAlias[][],
  restDependsOn: readonly string[] | undefined,
): HopNode[] {
  return groups.map((aliases, index) => {
    const completesIds = aliases.flatMap(alias => alias.completesIds ?? []);
    const id = completesIds[0] ?? `${node.id ?? 'split'}_${index}`;
    const dependsOn = index === groups.length - 1 ? restDependsOn : aliases[0]?.dependsOn;
    if (aliases.length === 1) {
      const alias = aliases[0]!;
      return {
        kind: 'Fetch' as const,
        id,
        completesIds: completesIds.length ? completesIds : [id],
        ...(dependsOn?.length ? { dependsOn: [...dependsOn] } : {}),
        subschema: node.subschema,
        entityTypeName: alias.entityTypeName,
        selectionSet: alias.selectionSet,
        flattenPaths: alias.flattenPaths,
        runIf: alias.runIf,
      };
    }
    return {
      kind: 'BatchFetch' as const,
      id,
      completesIds: completesIds.length ? completesIds : [id],
      ...(dependsOn?.length ? { dependsOn: [...dependsOn] } : {}),
      subschema: node.subschema,
      aliases: aliases.map((alias, aliasIndex) => ({ ...alias, alias: `_e${aliasIndex}` })),
    };
  });
}

function peelKey(
  node: Extract<PlanDraftNode, { kind: 'BatchFetch' }>,
  key: string,
): HopNode[] | null {
  const early: StitchBatchAlias[] = [];
  const rest: StitchBatchAlias[] = [];
  for (const alias of node.aliases) {
    if (depsKey(alias.dependsOn ?? node.dependsOn) === key) {
      early.push(alias);
    } else {
      rest.push(alias);
    }
  }
  if (!early.length || !rest.length) {
    return null;
  }
  return partsFromAliases(node, [early, rest], node.dependsOn);
}

function aliasProvidesRequired(
  alias: { entityTypeName: string; selectionSet: StitchBatchAlias['selectionSet'] },
  consumerType: string,
  required: ReadonlySet<string>,
): boolean {
  if (alias.entityTypeName !== consumerType || !required.size) {
    return false;
  }
  const selected = collectMergeKeyResponseNames(alias.selectionSet);
  for (const name of required) {
    if (selected.has(name)) {
      return true;
    }
  }
  return false;
}

function rewriteDependsOn(
  root: PlanDraftNode,
  oldIds: ReadonlySet<string>,
  parts: readonly HopNode[],
  planCtx: PlanCtx,
): PlanDraftNode {
  const owner = new Map<string, string>();
  for (const part of parts) {
    for (const id of part.completesIds ?? (part.id ? [part.id] : [])) {
      owner.set(id, part.id!);
    }
  }
  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Fetch' || node.kind === 'BatchFetch') {
      const dependsOn = node.dependsOn;
      let next = node;
      if (dependsOn?.some(id => oldIds.has(id))) {
        const kept = dependsOn.filter(id => !oldIds.has(id));
        const chosen = new Set<string>();
        for (const dep of dependsOn) {
          const mapped = oldIds.has(dep) ? owner.get(dep) : undefined;
          if (mapped) {
            chosen.add(mapped);
          }
        }
        const fetches =
          node.kind === 'Fetch'
            ? [node]
            : node.aliases.map(alias => ({
                entityTypeName: alias.entityTypeName,
                selectionSet: alias.selectionSet,
                subschema: node.subschema,
              }));
        for (const fetch of fetches) {
          if (!fetch.entityTypeName) {
            continue;
          }
          const required = new Set<string>();
          for (const dep of collectRequiresDeps(
            planCtx.stitchingInfo,
            { kind: 'Fetch', ...fetch },
            planCtx,
          )) {
            if (dep.name.value !== '__typename') {
              required.add(mergeKeyResponseName(dep));
            }
          }
          if (!required.size) {
            continue;
          }
          for (const part of parts) {
            const aliases =
              part.kind === 'BatchFetch'
                ? part.aliases
                : part.kind === 'Fetch' && part.entityTypeName
                  ? [{ entityTypeName: part.entityTypeName, selectionSet: part.selectionSet }]
                  : [];
            if (
              aliases.some(alias => aliasProvidesRequired(alias, fetch.entityTypeName!, required))
            ) {
              chosen.add(part.id!);
            }
          }
        }
        if (!chosen.size) {
          for (const part of parts) {
            if (part.id) {
              chosen.add(part.id);
            }
          }
        }
        next = { ...node, dependsOn: [...kept, ...chosen] };
      }
      return next.continue ? { ...next, continue: rewrite(next.continue) } : next;
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'Island') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    return node;
  };
  return rewrite(root);
}

function replaceNode(root: PlanDraftNode, target: PlanDraftNode, parts: HopNode[]): PlanDraftNode {
  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node === target) {
      return parts.length === 1 ? parts[0]! : { kind: 'Parallel', nodes: parts };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (
      (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') &&
      node.continue
    ) {
      return { ...node, continue: rewrite(node.continue) };
    }
    return node;
  };
  return rewrite(root);
}

function applySplit(
  root: PlanDraftNode,
  node: Extract<PlanDraftNode, { kind: 'BatchFetch' }>,
  parts: HopNode[],
  planCtx: PlanCtx,
): PlanDraftNode {
  const oldIds = new Set<string>(
    [node.id, ...(node.completesIds ?? [])].filter(Boolean) as string[],
  );
  return rewriteDependsOn(replaceNode(root, node, parts), oldIds, parts, planCtx);
}

/**
 * Cross-wave fold can put an early `@requires` provider in the same subgraph fetch
 * as a later wave. Peel one ready-set out of that batch only when the peel
 * lowers plan depth, preferring the peel that adds the fewest fetches.
 */
export function splitDelayedRequiresBatches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  let current = root;
  let depth = planDepth(current);
  const nodes: HopNode[] = [];
  collectExecutableNodes(current, nodes, {});
  for (const node of nodes) {
    if (node.kind !== 'BatchFetch' || node.aliases.length < 2) {
      continue;
    }
    const union = depsKey(node.dependsOn);
    const keys = new Set<string>();
    for (const alias of node.aliases) {
      const key = depsKey(alias.dependsOn ?? node.dependsOn);
      if (key !== union) {
        keys.add(key);
      }
    }
    let best: { plan: PlanDraftNode; depth: number; hops: number } | null = null;
    for (const key of keys) {
      const parts = peelKey(node, key);
      if (!parts) {
        continue;
      }
      const next = applySplit(current, node, parts, planCtx);
      const nextDepth = planDepth(next);
      const hops = hopCount(next);
      if (nextDepth >= depth) {
        continue;
      }
      if (!best || nextDepth < best.depth || (nextDepth === best.depth && hops < best.hops)) {
        best = { plan: next, depth: nextDepth, hops };
      }
    }
    if (best) {
      current = best.plan;
      depth = best.depth;
    }
  }
  return current;
}
