import { Kind, type SelectionNode, type SelectionSetNode } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collectRequiresDeps, contextProviderDependsOn } from './dependsOnCore.js';
import {
  fieldsNamed,
  keySelectionSetsForSubschema,
  pathExistsInSchema,
  selectionProducesPathSuffix,
} from './dependsOnHelpers.js';
import { resolveToArgsDependsOn } from './dependsOnMore.js';
import { fetchFlattenPaths, pathIsPrefix, pathsEqual } from './paths.js';
import { collectSelectedFieldNames } from './requires.js';

type EntityFetch = Extract<PlanDraftNode, { kind: 'Fetch' }>;

function keyFieldSets(stitchingInfo: StitchingInfo, fetch: EntityFetch): string[][] {
  if (!fetch.entityTypeName) {
    return [];
  }
  const merged = stitchingInfo.mergedTypes[fetch.entityTypeName];
  const sets: string[][] = [];
  for (const keySel of keySelectionSetsForSubschema(merged, fetch.subschema)) {
    const fields: string[] = [];
    for (const sel of keySel.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        fields.push(sel.alias?.value ?? sel.name.value);
      }
    }
    if (fields.length) {
      sets.push(fields);
    }
  }
  return sets;
}

function producerPaths(producer: EntityFetch): PathSegment[][] {
  const paths = fetchFlattenPaths(producer);
  if (paths.length) {
    return paths;
  }
  if (!producer.rootField) {
    return [];
  }
  return [[producer.rootField.alias?.value ?? producer.rootField.name.value]];
}

function selectionAtSuffix(
  selectionSet: SelectionSetNode,
  suffix: PathSegment[],
  fragments: PlanCtx['fragments'],
): SelectionSetNode | undefined {
  if (!suffix.length) {
    return selectionSet;
  }
  const head = suffix[0];
  if (typeof head !== 'string') {
    return selectionAtSuffix(selectionSet, suffix.slice(1), fragments);
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const nested = selectionAtSuffix(sel.selectionSet, suffix, fragments);
      if (nested) {
        return nested;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments?.[sel.name.value];
      if (frag) {
        const nested = selectionAtSuffix(frag.selectionSet, suffix, fragments);
        if (nested) {
          return nested;
        }
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = sel.alias?.value ?? sel.name.value;
    if (key !== head) {
      continue;
    }
    if (suffix.length === 1) {
      return sel.selectionSet;
    }
    if (sel.selectionSet) {
      return selectionAtSuffix(sel.selectionSet, suffix.slice(1), fragments);
    }
  }
  return undefined;
}

function selectionSatisfiesKeys(
  selectionSet: SelectionSetNode | undefined,
  keySets: readonly string[][],
): boolean {
  if (!keySets.length) {
    return true;
  }
  if (!selectionSet) {
    return false;
  }
  const provided = collectSelectedFieldNames(selectionSet);
  return keySets.some(fields => fields.every(field => provided.has(field)));
}

function producerCoversLater(
  producer: EntityFetch,
  later: EntityFetch,
  keySets: readonly string[][],
  planCtx: PlanCtx,
): boolean {
  const laterPaths = fetchFlattenPaths(later);
  if (!laterPaths.length) {
    return false;
  }
  const paths = producerPaths(producer);
  for (const laterPath of laterPaths) {
    let covered = false;
    for (const producerPath of paths) {
      if (pathsEqual(producerPath, laterPath)) {
        if (selectionSatisfiesKeys(producer.selectionSet, keySets)) {
          covered = true;
          break;
        }
      }
      if (pathIsPrefix(producerPath, laterPath) && producerPath.length < laterPath.length) {
        const suffix = laterPath.slice(producerPath.length);
        if (
          selectionProducesPathSuffix(producer.selectionSet, suffix, planCtx.fragments) &&
          selectionSatisfiesKeys(
            selectionAtSuffix(producer.selectionSet, suffix, planCtx.fragments),
            keySets,
          ) &&
          pathExistsInSchema(
            producer.subschema.transformedSchema,
            producer.entityTypeName,
            suffix,
            producer.selectionSet,
            planCtx.fragments,
          )
        ) {
          covered = true;
          break;
        }
      }
    }
    if (!covered) {
      return false;
    }
  }
  return true;
}

/** Parent or same-path re-fetch whose paths sit on the later fetch's paths. */
function depSitsOnLaterPaths(dep: EntityFetch, later: EntityFetch): boolean {
  const laterPaths = fetchFlattenPaths(later);
  const depPaths = producerPaths(dep);
  if (!laterPaths.length || !depPaths.length) {
    return false;
  }
  return depPaths.every(depPath =>
    laterPaths.some(
      laterPath =>
        pathsEqual(depPath, laterPath) ||
        (pathIsPrefix(depPath, laterPath) && depPath.length < laterPath.length),
    ),
  );
}

function earlierProvidesRequiredField(
  stitchingInfo: StitchingInfo,
  later: EntityFetch,
  earlier: EntityFetch,
  planCtx: PlanCtx,
): boolean {
  const required = collectRequiresDeps(stitchingInfo, later, planCtx);
  if (!required.length || !later.entityTypeName) {
    return false;
  }
  const keys = keySelectionSetsForSubschema(
    stitchingInfo.mergedTypes[later.entityTypeName],
    later.subschema,
  );
  return providesBeyondKeys(
    required,
    earlier.selectionSet.selections,
    keys.flatMap(key => key.selections),
  );
}

/**
 * True when `provided` has a required field that is not part of a key. Compares objects
 * field by field: the key `site { code }` does not cover the required `site { floor }`.
 */
function providesBeyondKeys(
  required: readonly SelectionNode[],
  provided: readonly SelectionNode[],
  keys: readonly SelectionNode[],
): boolean {
  return required.some(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return providesBeyondKeys(selection.selectionSet.selections, provided, keys);
    }
    if (selection.kind !== Kind.FIELD || selection.name.value === '__typename') {
      return false;
    }
    const providedFields = fieldsNamed(provided, selection.name.value);
    if (!providedFields.length) {
      return false;
    }
    const keyFields = fieldsNamed(keys, selection.name.value);
    if (!keyFields.length) {
      return true;
    }
    return (
      selection.selectionSet != null &&
      providesBeyondKeys(
        selection.selectionSet.selections,
        providedFields.flatMap(field => field.selectionSet?.selections ?? []),
        keyFields.flatMap(field => field.selectionSet?.selections ?? []),
      )
    );
  });
}

function fetchDepths(fetches: EntityFetch[], byId: Map<string, EntityFetch>): Map<string, number> {
  const memo = new Map<string, number>();
  const depthOf = (id: string, stack: Set<string>): number => {
    const cached = memo.get(id);
    if (cached != null) return cached;
    const node = byId.get(id);
    if (!node || stack.has(id)) return 0;
    stack.add(id);
    let depth = 1;
    for (const dep of node.dependsOn ?? []) depth = Math.max(depth, 1 + depthOf(dep, stack));
    stack.delete(id);
    memo.set(id, depth);
    return depth;
  };
  const depths = new Map<string, number>();
  for (const fetch of fetches) {
    if (fetch.id) depths.set(fetch.id, depthOf(fetch.id, new Set()));
  }
  return depths;
}

/**
 * Drop a later fetch's wait on a re-fetch when one dependency already returns
 * the representation keys. One covering dependency always stays.
 */
export function dropRedundantSamePathKeyDeps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const stitchingInfo = planCtx.stitchingInfo;
  const fetches: EntityFetch[] = [];
  collectExecutableNodes(root, fetches, {});
  const byId = new Map<string, EntityFetch>();
  for (const fetch of fetches) {
    if (fetch.kind !== 'Fetch' || !fetch.id) {
      continue;
    }
    byId.set(fetch.id, fetch);
    for (const id of fetch.completesIds ?? []) {
      byId.set(id, fetch);
    }
  }
  const depths = fetchDepths(fetches, byId);

  const nextDeps = new Map<string, string[]>();
  for (const later of fetches) {
    if (later.kind !== 'Fetch' || !later.id || !later.dependsOn?.length) {
      continue;
    }
    const keySets = keyFieldSets(stitchingInfo, later);
    const covers = later.dependsOn.filter(depId => {
      const earlier = byId.get(depId);
      return earlier != null && producerCoversLater(earlier, later, keySets, planCtx);
    });
    let keeper: string | undefined;
    for (const depId of covers) {
      if (
        keeper == null ||
        (depths.get(depId) ?? Number.POSITIVE_INFINITY) <
          (depths.get(keeper) ?? Number.POSITIVE_INFINITY)
      ) {
        keeper = depId;
      }
    }
    const kept: string[] = [];
    for (const depId of later.dependsOn) {
      const earlier = byId.get(depId);
      if (earlier == null || depId === keeper) {
        kept.push(depId);
        continue;
      }
      if (earlierProvidesRequiredField(stitchingInfo, later, earlier, planCtx)) {
        kept.push(depId);
        continue;
      }
      // `@fromContext` providers can sit on a sibling path and still have to
      // finish before the later fetch reads the context value.
      if (contextProviderDependsOn(stitchingInfo, later, earlier, planCtx)) {
        kept.push(depId);
        continue;
      }
      if (later.resolveToWrite && resolveToArgsDependsOn(later, earlier, planCtx)) {
        kept.push(depId);
        continue;
      }
      const keeperFetch = keeper != null ? byId.get(keeper) : undefined;
      const depProducesKeys = producerCoversLater(earlier, later, keySets, planCtx);
      const sameScope =
        keeperFetch != null &&
        (keeperFetch.rootField != null ||
          (keeperFetch.subschema === earlier.subschema &&
            keeperFetch.entityTypeName === earlier.entityTypeName));
      const redundantCover = keeper != null && depProducesKeys && sameScope;
      const redundantParent =
        keeper != null && !depProducesKeys && depSitsOnLaterPaths(earlier, later);
      if (!redundantCover && !redundantParent) {
        kept.push(depId);
      }
    }
    nextDeps.set(later.id, kept);
  }

  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Fetch') {
      const dependsOn = node.id ? nextDeps.get(node.id) : undefined;
      const next =
        dependsOn == null
          ? node
          : dependsOn.length
            ? { ...node, dependsOn }
            : { ...node, dependsOn: undefined };
      return next.continue ? { ...next, continue: rewrite(next.continue) } : next;
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'BatchFetch' || node.kind === 'Island') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    return node;
  };
  return rewrite(root);
}
