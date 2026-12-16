import { Kind, type DirectiveNode } from 'graphql';
import type { PlanDraftNode, StitchRunIfClause } from '../../types.js';
import { nodeCompletesIdList } from '../optimize/foldHelpers.js';
import { islandFlattenPaths } from '../optimize/paths.js';
import { typeGuardsKey } from '../typeGuards.js';
import { isUnconditionallyOmittedByDirectives } from './nodeMeta.js';

/**
 * `@skip`/`@include` clauses from fragment/field directives → Island `runIf`.
 */
export function skipIncludeGateFromDirectives(
  directives: readonly DirectiveNode[] | undefined,
): { omit: true } | { clauses: StitchRunIfClause[] } {
  if (isUnconditionallyOmittedByDirectives(directives)) {
    return { omit: true };
  }
  const clauses: StitchRunIfClause[] = [];
  for (const dir of directives ?? []) {
    if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
      continue;
    }
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (arg?.value.kind !== Kind.VARIABLE) {
      continue;
    }
    clauses.push({
      variable: arg.value.name.value,
      equals: dir.name.value === 'include',
    });
  }
  return { clauses };
}

/**
 * Contract key for overlapping local nodes (no parent type). Compatible
 * Island / resolveToWrite Fetches that can share a runtime parent are merged
 * so execute does not overwrite and drop subfields (`Node.author` +
 * `Book.author`). Incompatible parent types under the same contract stay
 * separate (see `parentTypeNamesCanShareRuntimeParent`).
 *
 * Includes `sourceArgTemplates` so different literal/context templates do not
 * collapse via `mergeLocalFieldNodes` (coalesceFetchKey runs later and cannot
 * recover a discarded template map).
 *
 * @internal Exported for resolveToWrite merge-identity regressions.
 */
export function localFieldNodeContractKey(node: PlanDraftNode): string | null {
  if (node.kind === 'Island') {
    return `Island:${node.fieldNode.alias?.value ?? node.fieldNode.name.value}:${islandFlattenPaths(
      node,
    )
      .map(p => p.join('\0'))
      .join('/')}${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
  }
  if (node.kind === 'Fetch' && node.resolveToWrite) {
    const rtw = node.resolveToWrite;
    // Include delegated root field so Book.author→bookAuthor and
    // Node.author→nodeAuthor never share a contract key (merge would keep
    // only the first source field and mis-route Magazine via widened Node).
    const rootFieldName = node.rootField?.alias?.value ?? node.rootField?.name.value ?? '';
    return `FetchRtw:${rtw.responseKey}:${(node.flattenPaths ?? [])
      .map(p => p.join('\0'))
      .join(
        '/',
      )}:${node.subschema.name ?? ''}:${rootFieldName}:${rtw.resultPath ?? ''}:${rtw.operation ?? ''}:${JSON.stringify(
      rtw.argsFromParent ?? null,
    )}:${JSON.stringify(rtw.argsFromFieldArgs ?? null)}:${JSON.stringify(
      rtw.sourceArgTemplates ?? null,
    )}:${rtw.sourceArgsJsonSelection ?? ''}:${rtw.resultSelection ?? ''}${typeGuardsKey(
      node.parentTypeGuard,
      node.ancestorTypeGuards,
    )}`;
  }
  if (node.kind === 'BatchFetch' && node.resolveToBatch) {
    const rtb = node.resolveToBatch;
    const flatten = node.aliases.flatMap(a => a.flattenPaths);
    return `BatchRtb:${rtb.parentTypeName ?? ''}.${rtb.responseKey}:${flatten
      .map(p => p.join('\0'))
      .join('/')}:${node.subschema.name ?? ''}:${rtb.keyField}:${rtb.keysArg}:${
      rtb.valueKeyField ?? ''
    }:${rtb.resultPath ?? ''}:${rtb.operation ?? ''}:${JSON.stringify(
      rtb.additionalArgTemplates ?? null,
    )}:${rtb.sourceArgsJsonSelection ?? ''}:${rtb.additionalArgsJsonSelection ?? ''}:${
      rtb.resultSelection ?? ''
    }${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
  }
  return null;
}

/**
 * True when coalescing `a`+`b` would create a dependsOn cycle using the
 * *original* schedules (before mergeLocalFieldNodeDependencyMeta strips self
 * completesIds). Includes transitive waits through nodes outside the pair.
 */
export function localFieldNodeMergeWouldCreateDependsOnCycle(
  a: { id?: string; completesIds?: string[]; dependsOn?: string[] },
  b: { id?: string; completesIds?: string[]; dependsOn?: string[] },
  nodeByCompletesId?: Map<string, { dependsOn?: string[] }>,
): boolean {
  const aIds = nodeCompletesIdList(a);
  const bIds = nodeCompletesIdList(b);
  const groupIds = new Set([...aIds, ...bIds]);
  if (!groupIds.size) {
    return false;
  }
  const aDeps = a.dependsOn;
  const bDeps = b.dependsOn;
  // Direct: either node waits on the other's completion id.
  if (aDeps != null) {
    for (const d of aDeps) {
      if (bIds.includes(d)) {
        return true;
      }
    }
  }
  if (bDeps != null) {
    for (const d of bDeps) {
      if (aIds.includes(d)) {
        return true;
      }
    }
  }
  if (!nodeByCompletesId?.size) {
    return false;
  }
  // Transitive: outside wait → … → group member (A→X→B when merging A+B).
  const outsideDeps = new Set<string>();
  if (aDeps != null) {
    for (const d of aDeps) {
      if (!groupIds.has(d)) {
        outsideDeps.add(d);
      }
    }
  }
  if (bDeps != null) {
    for (const d of bDeps) {
      if (!groupIds.has(d)) {
        outsideDeps.add(d);
      }
    }
  }
  if (!outsideDeps.size) {
    return false;
  }
  const seen = new Set<string>();
  const stack = [...outsideDeps];
  while (stack.length) {
    const id = stack.pop()!;
    if (groupIds.has(id)) {
      return true;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const node = nodeByCompletesId.get(id);
    if (!node) {
      continue;
    }
    const nodeDeps = node.dependsOn;
    if (nodeDeps != null) {
      for (const d of nodeDeps) {
        stack.push(d);
      }
    }
  }
  return false;
}

export function indexNodesByCompletesId(
  nodes: ReadonlyArray<PlanDraftNode>,
): Map<string, { dependsOn?: string[] }> {
  const map = new Map<string, { dependsOn?: string[] }>();
  const visit = (n: PlanDraftNode) => {
    if (n.kind === 'Fetch' || n.kind === 'BatchFetch' || n.kind === 'Island') {
      for (const id of nodeCompletesIdList(n)) {
        map.set(id, n);
      }
      if (n.continue) {
        visit(n.continue);
      }
    } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      for (const c of n.nodes) {
        visit(c);
      }
    } else if (n.kind === 'Condition') {
      if (n.ifClause) {
        visit(n.ifClause);
      }
      if (n.elseClause) {
        visit(n.elseClause);
      }
    }
  };
  for (const h of nodes) {
    visit(h);
  }
  return map;
}
