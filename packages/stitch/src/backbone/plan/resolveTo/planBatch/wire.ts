import type { PathSegment, QueryPlanBuildNode } from '../../../types.js';
import type { ResolveToArgValue } from '../arg/index.js';
import {
  rootInputSuffixesFromResolveToTemplates,
  SIMPLE_RESOLVE_TO_PARENT_PATH,
} from '../config.js';
import { parentPathsFromJsonSelection } from '../jsonSelection/index.js';
import { resolveToBatchInputPathSuffixes } from './deps.js';

function fetchFlattenPaths(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): PathSegment[][] {
  if (!node.flattenPaths?.length) {
    return [];
  }
  return node.flattenPaths.map(p => [...p]);
}

function pathsEqual(a: PathSegment[], b: PathSegment[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((seg, i) => seg === b[i]);
}

function pathIsPrefix(shorter: PathSegment[], longer: PathSegment[]): boolean {
  if (shorter.length >= longer.length) {
    return false;
  }
  return shorter.every((seg, i) => seg === longer[i]);
}

/**
 * After ids are assigned, make resolveToBatch nodes wait on sibling nodes that
 * write `{root.*}` / keyField inputs (including other resolveTo BatchFetches).
 */
export function wireResolveToBatchArgDeps(root: QueryPlanBuildNode): QueryPlanBuildNode {
  type WriteProducer = { id: string; paths: PathSegment[][] };
  const writes: WriteProducer[] = [];
  const collectWrites = (node: QueryPlanBuildNode): void => {
    if (node.kind === 'FetchNode' && node.id) {
      if (node.resolveToWrite?.responseKey) {
        writes.push({
          id: node.id,
          paths: (node.flattenPaths ?? []).map(fp => [...fp, node.resolveToWrite!.responseKey]),
        });
      } else {
        for (const fp of fetchFlattenPaths(node)) {
          writes.push({ id: node.id, paths: [fp] });
        }
        if (node.rootField) {
          const rk = node.rootField.alias?.value ?? node.rootField.name.value;
          writes.push({ id: node.id, paths: [[rk]] });
        }
      }
    }
    if (node.kind === 'BatchFetchNode' && node.resolveToBatch && node.id) {
      const rk = node.resolveToBatch.responseKey;
      writes.push({
        id: node.id,
        paths: node.aliases.flatMap(a => a.flattenPaths.map(fp => [...fp, rk])),
      });
    }
    if (node.kind === 'IslandNode' && node.id) {
      const rk = node.fieldNode.alias?.value ?? node.fieldNode.name.value;
      const paths = node.flattenPaths?.length ? node.flattenPaths.map(fp => [...fp, rk]) : [[rk]];
      writes.push({ id: node.id, paths });
    }
    if (
      (node.kind === 'FetchNode' ||
        node.kind === 'BatchFetchNode' ||
        node.kind === 'IslandNode' ||
        node.kind === 'SubscriptionNode') &&
      node.continue
    ) {
      collectWrites(node.continue);
    } else if (node.kind === 'ConditionNode') {
      if (node.ifClause) {
        collectWrites(node.ifClause);
      }
      if (node.elseClause) {
        collectWrites(node.elseClause);
      }
    } else if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      for (const child of node.nodes) {
        collectWrites(child);
      }
    }
  };
  collectWrites(root);

  const producersFor = (path: PathSegment[]): string[] => {
    const ids: string[] = [];
    for (const w of writes) {
      for (const wp of w.paths) {
        if (pathIsPrefix(wp, path) || pathsEqual(wp, path)) {
          ids.push(w.id);
        }
      }
    }
    return ids;
  };

  const rootInputSuffixesFromTemplates = (
    templates: Record<string, ResolveToArgValue> | undefined,
  ): PathSegment[][] => rootInputSuffixesFromResolveToTemplates(templates);

  const addProducerWaits = (
    dependsOn: Set<string>,
    selfIds: ReadonlySet<string>,
    bases: PathSegment[][],
    inputSuffixes: PathSegment[][],
  ): void => {
    for (const base of bases) {
      // Empty parent path: root resolve-to args read rootValue, not gateway data.
      if (!base.length) {
        continue;
      }
      for (const suffix of inputSuffixes) {
        const full = [...base, ...suffix];
        for (let len = base.length + 1; len <= full.length; len++) {
          for (const id of producersFor(full.slice(0, len))) {
            if (!selfIds.has(id)) {
              dependsOn.add(id);
            }
          }
        }
      }
    }
  };

  const rewrite = (node: QueryPlanBuildNode): QueryPlanBuildNode => {
    if (node.kind === 'BatchFetchNode' && node.resolveToBatch) {
      const batch = node.resolveToBatch;
      const dependsOn = new Set(node.dependsOn ?? []);
      const inputSuffixes = resolveToBatchInputPathSuffixes(batch);
      const selfIds = new Set(
        node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
      );
      addProducerWaits(
        dependsOn,
        selfIds,
        node.aliases.flatMap(a => a.flattenPaths),
        inputSuffixes,
      );
      return {
        ...node,
        dependsOn: [...dependsOn],
        continue: node.continue ? rewrite(node.continue) : undefined,
      };
    }
    if (node.kind === 'FetchNode' && node.resolveToWrite) {
      // Nested resolveToWrite that reads `{root.account.num}` must wait on the
      // BatchFetch/Fetch that writes gateway response key `account` (not only
      // sibling BatchFetch consumers).
      const rtw = node.resolveToWrite;
      const dependsOn = new Set(node.dependsOn ?? []);
      const inputSuffixes: PathSegment[][] = [
        ...rootInputSuffixesFromTemplates(rtw.sourceArgTemplates),
      ];
      for (const path of Object.values(rtw.argsFromParent ?? {})) {
        if (typeof path === 'string' && SIMPLE_RESOLVE_TO_PARENT_PATH.test(path)) {
          inputSuffixes.push(path.split('.'));
        }
      }
      for (const parts of parentPathsFromJsonSelection(rtw.sourceArgsJsonSelection)) {
        if (parts.length && SIMPLE_RESOLVE_TO_PARENT_PATH.test(parts.join('.'))) {
          inputSuffixes.push(parts);
        }
      }
      const selfIds = new Set(
        node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
      );
      addProducerWaits(dependsOn, selfIds, node.flattenPaths ?? [], inputSuffixes);
      return {
        ...node,
        dependsOn: [...dependsOn],
        continue: node.continue ? rewrite(node.continue) : undefined,
      };
    }
    if (
      node.kind === 'FetchNode' ||
      node.kind === 'IslandNode' ||
      node.kind === 'SubscriptionNode'
    ) {
      return {
        ...node,
        continue: node.continue ? rewrite(node.continue) : undefined,
      };
    }
    if (node.kind === 'ConditionNode') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { kind: node.kind, nodes: node.nodes.map(rewrite) };
    }
    return node;
  };
  return rewrite(root);
}
