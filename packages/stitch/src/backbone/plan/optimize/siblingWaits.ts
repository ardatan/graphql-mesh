import { isObjectType, type GraphQLSchema } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { selectionHasContextArguments } from '../../contextArguments.js';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  nodeProducers,
  returnsAll,
  selectionsAt,
  sharesLeaf,
  type Producer,
} from './awaitedFields.js';
import { collectRequiresDeps } from './dependsOnCore.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { isFoldableEntityNode, nodeCompletesIdList } from './foldHelpers.js';
import type { ExecutableNode } from './nodeTypes.js';
import { fetchFlattenPaths, pathIsPrefix, pathsEqual } from './paths.js';

type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/**
 * Drops the wait of an entity fetch for another fetch of the same entity that returns
 * nothing it reads. `tax @requires(fields: "site { floor }")` does not need
 * `site { owner }`, although both name `site`.
 *
 * Only done when the fetch can then share a request with another fetch of its subgraph
 * that waits for the same nodes.
 */
export function dropUnneededSiblingWaits(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, ExecutableNode>();
  for (const node of nodes) {
    for (const id of nodeCompletesIdList(node)) {
      byId.set(id, node);
    }
  }
  const producersOf = new Map<ExecutableNode, Producer[] | null>();
  const producers = (node: ExecutableNode) => {
    let found = producersOf.get(node);
    if (found === undefined) {
      found = nodeProducers(node, planCtx);
      producersOf.set(node, found);
    }
    return found;
  };
  const foldable = nodes.filter(isFoldableEntityNode);
  const perSubschema = new Map<Subschema, number>();
  for (const node of foldable) {
    perSubschema.set(node.subschema, (perSubschema.get(node.subschema) ?? 0) + 1);
  }
  const nextDeps = new Map<FetchNode, string[]>();
  for (const later of nodes) {
    if (
      later.kind !== 'Fetch' ||
      !later.id ||
      !later.entityTypeName ||
      later.rootField ||
      later.resolveToWrite ||
      !later.dependsOn?.length ||
      (perSubschema.get(later.subschema) ?? 0) < 2
    ) {
      continue;
    }
    const typeName = later.entityTypeName;
    const merged = planCtx.stitchingInfo.mergedTypes[typeName];
    const keys = keySelectionSetsForSubschema(merged, later.subschema);
    const paths = fetchFlattenPaths(later);
    if (!keys.length || !paths.length) {
      continue;
    }
    const waits = [...new Set(later.dependsOn.map(id => byId.get(id)))];
    if (waits.includes(undefined)) {
      continue;
    }
    if (!waits.some(wait => isSibling(wait!, typeName, paths))) {
      continue;
    }
    if (
      foldable.some(
        other =>
          other !== later &&
          other.subschema === later.subschema &&
          other.dependsOn?.length === later.dependsOn!.length &&
          other.dependsOn.every(id => later.dependsOn!.includes(id)),
      )
    ) {
      // Already shares its waits with another fetch.
      continue;
    }
    const required = collectRequiresDeps(planCtx.stitchingInfo, later, planCtx);
    const reads = [...keys.flatMap(key => key.selections), ...required];
    const unneeded = new Set<ExecutableNode>();
    for (const wait of waits as ExecutableNode[]) {
      if (!mayBeSibling(wait, paths)) {
        continue;
      }
      const own = producers(wait);
      if (!own?.length) {
        continue;
      }
      const sibling = own.every(
        producer =>
          producer.paths.every(path =>
            paths.every(
              other =>
                pathsEqual(path, other) ||
                (!pathIsPrefix(path, other) && !pathIsPrefix(other, path)),
            ),
          ) &&
          (otherObjectType(planCtx.schema, producer.typeName, typeName) ||
            !producer.paths.some(path => paths.some(other => pathsEqual(path, other))) ||
            !sharesLeaf(reads, producer.selectionSet.selections)),
      );
      if (sibling) {
        unneeded.add(wait);
      }
    }
    if (
      !unneeded.size ||
      selectionHasContextArguments(
        planCtx.stitchingInfo,
        later.subschema,
        typeName,
        later.selectionSet,
        planCtx,
      )
    ) {
      continue;
    }
    // What the sibling waits for stays, so the fetch still waits for its parent.
    const kept = [
      ...new Set(
        later.dependsOn.flatMap(id => {
          const wait = byId.get(id)!;
          return unneeded.has(wait) ? (wait.dependsOn ?? []) : [id];
        }),
      ),
    ];
    const rest = [...new Set(kept.map(id => byId.get(id)))];
    if (!rest.length || rest.some(wait => !wait || unneeded.has(wait))) {
      continue;
    }
    const covered = paths.every(path =>
      rest.some(wait =>
        (producers(wait!) ?? []).some(producer => {
          if (producer.gated) {
            return false;
          }
          const at = selectionsAt(producer, path, typeName);
          return (
            at != null &&
            keys.some(key => returnsAll(key.selections, at)) &&
            returnsAll(required, at)
          );
        }),
      ),
    );
    if (covered) {
      nextDeps.set(later, kept);
    }
  }
  if (!nextDeps.size) {
    return root;
  }
  const waitKey = (deps: readonly string[] | undefined) => {
    const awaited = (ids: readonly string[] | undefined) =>
      new Set(ids?.flatMap(id => byId.get(id) ?? []));
    const waits = [...awaited(deps)];
    const earlier = new Set<ExecutableNode>();
    const visit = (node: ExecutableNode) => {
      for (const dep of awaited(node.dependsOn)) {
        if (!earlier.has(dep)) {
          earlier.add(dep);
          visit(dep);
        }
      }
    };
    waits.forEach(visit);
    return waits
      .filter(wait => !earlier.has(wait))
      .map(wait => nodes.indexOf(wait))
      .sort()
      .join(',');
  };
  const shares = (fetch: FetchNode, key: string, depsOf: (node: ExecutableNode) => string) =>
    foldable.some(
      other => other !== fetch && other.subschema === fetch.subschema && depsOf(other) === key,
    );
  const dropped = new Map<FetchNode, string[]>();
  for (const [fetch, deps] of nextDeps) {
    const before = waitKey(fetch.dependsOn);
    const after = waitKey(deps);
    if (
      before !== after &&
      shares(fetch, after, other =>
        waitKey((other.kind === 'Fetch' && nextDeps.get(other)) || other.dependsOn),
      )
    ) {
      dropped.set(fetch, deps);
    }
  }
  if (!dropped.size) {
    return root;
  }
  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'Fetch') {
      const dependsOn = dropped.get(node);
      const next = dependsOn ? { ...node, dependsOn } : node;
      return next.continue ? { ...next, continue: rewrite(next.continue) } : next;
    }
    if (node.kind === 'BatchFetch' || node.kind === 'Island') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    return node;
  };
  return rewrite(root);
}

/** Rules out waits that return something above or below `paths`, before reading their fields. */
function mayBeSibling(node: ExecutableNode, paths: PathSegment[][]): boolean {
  const unrelated = (path: PathSegment[]) =>
    paths.every(
      other =>
        pathsEqual(path, other) || (!pathIsPrefix(path, other) && !pathIsPrefix(other, path)),
    );
  if (node.kind === 'BatchFetch') {
    return node.aliases.every(alias => alias.flattenPaths.every(unrelated));
  }
  return node.kind === 'Fetch' && !node.rootField && fetchFlattenPaths(node).every(unrelated);
}

function isSibling(node: ExecutableNode, typeName: string, paths: PathSegment[][]): boolean {
  const at = (type: string | undefined, own: readonly PathSegment[][]) =>
    type === typeName && own.some(path => paths.some(other => pathsEqual(path, other)));
  if (node.kind === 'BatchFetch') {
    return node.aliases.some(alias => at(alias.entityTypeName, alias.flattenPaths));
  }
  return (
    node.kind === 'Fetch' && !node.rootField && at(node.entityTypeName, fetchFlattenPaths(node))
  );
}

function otherObjectType(schema: GraphQLSchema, a: string, b: string): boolean {
  return a !== b && isObjectType(schema.getType(a)) && isObjectType(schema.getType(b));
}
