import type { PathSegment, QueryPlanBuildNode } from '../../types.js';
import { resolveToBatchInputPathSuffixes } from '../resolveTo/planBatch/deps.js';
import { wireResolveToBatchArgDeps } from '../resolveTo/planBatch/wire.js';
import { collectAnnotatedIds } from './annotateHelpers.js';
import { forEachExecutableFetchOccurrence } from './fetchWalk.js';
import { fetchFlattenPaths, pathIsPrefix, pathsEqual } from './paths.js';

export function assignDepsOnly(
  root: QueryPlanBuildNode,
  fetchDepMap: Map<number, { id: string; dependsOn: string[] }>,
  opts: { serializeSequences: boolean },
): QueryPlanBuildNode {
  // First pass: materialize Fetch nodes with ids so Islands can depend on
  // path-producing nodes (nested Island under books[] waits for books Fetch).
  // Ordinals follow {@link forEachExecutableFetchOccurrence} (same order as
  // collectExecutableFetches) so fetchDepMap slots stay aligned.
  type AnnotatedFetch = Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> & {
    id: string;
  };
  const annotatedFetches: AnnotatedFetch[] = [];
  const annotatedIslands: Array<{ id: string; paths: PathSegment[][] }> = [];
  let expectedOrdinals = 0;
  forEachExecutableFetchOccurrence(root, () => {
    expectedOrdinals++;
  });
  let counter = 0;
  let islandSeq = 0;

  const pathProducersFor = (paths: PathSegment[][] | undefined): string[] => {
    if (!paths?.length) {
      return [];
    }
    const ids: string[] = [];
    for (const fetch of annotatedFetches) {
      const fps = fetchFlattenPaths(fetch);
      for (const islandPath of paths) {
        for (const fp of fps) {
          // Fetch produces the Island parent when its path is a prefix of
          // (or equal to) the Island flatten path.
          if (pathIsPrefix(fp, islandPath) || pathsEqual(fp, islandPath)) {
            ids.push(fetch.id);
          }
        }
        // Root Fetch with response key matching Island path head.
        if (fetch.rootField) {
          const rk = fetch.rootField.alias?.value ?? fetch.rootField.name.value;
          if (islandPath[0] === rk) {
            ids.push(fetch.id);
          }
        }
      }
    }
    for (const island of annotatedIslands) {
      for (const islandPath of paths) {
        for (const wp of island.paths) {
          if (pathIsPrefix(wp, islandPath) || pathsEqual(wp, islandPath)) {
            ids.push(island.id);
          }
        }
      }
    }
    return [...new Set(ids)];
  };

  const assign = (node: QueryPlanBuildNode, islandBarrier: string[]): QueryPlanBuildNode => {
    if (node.kind === 'FetchNode') {
      const meta = fetchDepMap.get(counter) ?? {
        id: `f${counter}`,
        dependsOn: [] as string[],
      };
      counter++;
      const annotated = {
        ...node,
        id: meta.id,
        dependsOn: [...new Set([...meta.dependsOn, ...islandBarrier])],
        completesIds: [meta.id],
        continue: node.continue ? assign(node.continue, [...islandBarrier, meta.id]) : undefined,
      };
      annotatedFetches.push(annotated as AnnotatedFetch);
      return annotated;
    }
    if (node.kind === 'BatchFetchNode') {
      const completesIds: string[] = [];
      const dependsOn = new Set<string>(islandBarrier);
      for (let aliasIndex = 0; aliasIndex < node.aliases.length; aliasIndex++) {
        const meta = fetchDepMap.get(counter) ?? {
          id: `f${counter}`,
          dependsOn: [] as string[],
        };
        completesIds.push(meta.id);
        for (const d of meta.dependsOn) {
          dependsOn.add(d);
        }
        counter++;
      }
      // resolveToBatch only: wait for parent-producing Fetches (Book.author
      // waits for books) and for descendant producers of keyField / `{root.*}`
      // paths (books waits for books.account when keyField is account.num).
      // Skip for entity-merge BatchFetch; path producers there inflate nodes.
      if (node.resolveToBatch) {
        const batch = node.resolveToBatch;
        const inputSuffixes = resolveToBatchInputPathSuffixes(batch);
        for (const base of node.aliases.flatMap(a => a.flattenPaths)) {
          for (const id of pathProducersFor([base])) {
            dependsOn.add(id);
          }
          // Empty parent path: root batch key/args come from rootValue, not
          // sibling gateway writes (avoid mutation serialization cycles).
          if (!base.length) {
            continue;
          }
          for (const suffix of inputSuffixes) {
            const full = [...base, ...suffix];
            for (let len = base.length + 1; len <= full.length; len++) {
              for (const id of pathProducersFor([full.slice(0, len)])) {
                dependsOn.add(id);
              }
            }
          }
        }
      }
      for (const id of completesIds) {
        dependsOn.delete(id);
      }
      const batchId = completesIds[0];
      return {
        ...node,
        id: batchId,
        completesIds,
        dependsOn: [...dependsOn],
        continue: node.continue
          ? assign(node.continue, batchId ? [...islandBarrier, batchId] : islandBarrier)
          : undefined,
      };
    }
    if (node.kind === 'IslandNode') {
      const islandId = `is${islandSeq++}`;
      const islandPaths = node.flattenPaths;
      const producers = pathProducersFor(islandPaths);
      const rk = node.fieldNode.alias?.value ?? node.fieldNode.name.value;
      annotatedIslands.push({
        id: islandId,
        paths: islandPaths?.length ? islandPaths.map(fp => [...fp, rk]) : [[rk]],
      });
      return {
        ...node,
        id: islandId,
        dependsOn: [...new Set([...islandBarrier, ...producers])],
        completesIds: [islandId],
        continue: node.continue ? assign(node.continue, [...islandBarrier, islandId]) : undefined,
      };
    }
    if (node.kind === 'SubscriptionNode') {
      // Subscribe itself is not a ScheduledNode; annotate continue Fetches only.
      return {
        ...node,
        continue: node.continue ? assign(node.continue, islandBarrier) : undefined,
      };
    }
    if (node.kind === 'ConditionNode') {
      return {
        ...node,
        ifClause: node.ifClause ? assign(node.ifClause, islandBarrier) : undefined,
        elseClause: node.elseClause ? assign(node.elseClause, islandBarrier) : undefined,
      };
    }
    if (node.kind === 'Parallel') {
      return {
        kind: 'Parallel',
        nodes: node.nodes.map(c => assign(c, islandBarrier)),
      };
    }
    if (node.kind === 'Sequence') {
      if (!opts.serializeSequences) {
        return {
          kind: 'Sequence',
          nodes: node.nodes.map(c => assign(c, islandBarrier)),
        };
      }
      // Mutation document order: each sibling waits on prior siblings' nodes.
      const next: QueryPlanBuildNode[] = [];
      let barrier = islandBarrier;
      for (const child of node.nodes) {
        const assigned = assign(child, barrier);
        next.push(assigned);
        const completed: string[] = [];
        collectAnnotatedIds(assigned, completed);
        if (completed.length) {
          barrier = [...barrier, ...completed];
        }
      }
      return { kind: 'Sequence', nodes: next };
    }
    return node;
  };
  // Post-pass: index resolveTo BatchFetch/Fetch writes by gateway path and add
  // BatchFetch arg/keyField waits. pathProducersFor above only sees Fetches
  // visited so far (Parallel sibling order), so batch→batch deps need a full scan.
  const assigned = wireResolveToBatchArgDeps(assign(root, []));
  if (counter !== expectedOrdinals) {
    throw new Error(
      `assignDepsOnly ordinal drift: consumed ${counter}, fetchWalk expected ${expectedOrdinals}`,
    );
  }
  return assigned;
}
