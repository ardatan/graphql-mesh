import { GraphQLError, type SelectionSetNode } from 'graphql';
import { relocatedError } from '@graphql-tools/utils';
import { restoreMergeFieldErrorPath, type MergeFieldAliasRestore } from '../mergeEntry.js';
import type { BackboneExecutionContext, PathSegment, StitchLeafKeyNode } from '../types.js';
import { matchEntityParent } from './batchFetchNode.js';
import { collectEntitiesAtPathWithPaths, type ParentWithGatewayPath } from './entitiesAtPath.js';
import { pushMergeFailureErrors } from './errors.js';
import { leafKeysFromSelection } from './leafKeys.js';
import { rememberErrorSites } from './unlocatedErrors.js';

type Path = Array<string | number>;
type GatewayPathMap = Map<Record<string, any>, Path[]>;

/** One selection of an entity request, with the client objects that wait for it. */
export type EntityErrorTarget = {
  parents: ReadonlyArray<Record<string, any>>;
  /** Key position of each parent within this target; negative when not requested. */
  parentKeyIndex: readonly number[];
  /** Position of this target's first key among all keys of the request. */
  keyOffset: number;
  entityTypeName: string;
  flattenPaths: PathSegment[][];
  selectionSet: SelectionSetNode;
  leafKeySelection?: readonly StitchLeafKeyNode[];
  fieldAliasRestore?: MergeFieldAliasRestore;
  /** Response paths of the parents. Filled on the first error when absent. */
  gatewayPaths?: GatewayPathMap;
  /** Parent indices of each local key. Filled on the first error when absent. */
  parentsByKey?: Array<number[] | undefined>;
};

export function groupGatewayPaths(parents: Iterable<ParentWithGatewayPath>): GatewayPathMap {
  const map: GatewayPathMap = new Map();
  for (const { parent, gatewayPath } of parents) {
    const paths = map.get(parent);
    if (paths == null) {
      map.set(parent, [gatewayPath]);
    } else {
      paths.push(gatewayPath);
    }
  }
  return map;
}

/** Every response path of a parent: one object can sit at several positions. */
function gatewayPathsOf(
  ctx: BackboneExecutionContext,
  target: EntityErrorTarget,
  parent: Record<string, any>,
): Path[] {
  if (target.gatewayPaths == null) {
    const located: ParentWithGatewayPath[] = [];
    const chunk: Array<{ entity: Record<string, any>; gatewayPath: Path }> = [];
    for (const flattenPath of target.flattenPaths) {
      chunk.length = 0;
      // Read-only: do not promote non-null scalars into `{}` while mapping paths.
      collectEntitiesAtPathWithPaths(ctx.data, flattenPath, chunk, false);
      for (const { entity, gatewayPath } of chunk) {
        if (matchEntityParent(entity, target.entityTypeName, ctx.schema)) {
          located.push({ parent: entity, gatewayPath });
        }
      }
    }
    target.gatewayPaths = groupGatewayPaths(located);
  }
  return target.gatewayPaths.get(parent) ?? [[]];
}

/** Parent positions that asked for this local key. Built once per target. */
function parentIndicesOf(target: EntityErrorTarget, localKeyIndex: number): readonly number[] {
  if (target.parentsByKey == null) {
    const byKey: Array<number[] | undefined> = [];
    for (let i = 0; i < target.parents.length; i++) {
      const keyIndex = target.parentKeyIndex[i]!;
      if (keyIndex >= 0) {
        (byKey[keyIndex] ??= []).push(i);
      }
    }
    target.parentsByKey = byKey;
  }
  return target.parentsByKey[localKeyIndex] ?? [];
}

function runtimeTypeNameOf(parent: Record<string, any>): string | undefined {
  return typeof parent.__typename === 'string' ? parent.__typename : undefined;
}

/** Report `error` on each requested field of one parent, at each of its paths. */
export function pushEntityFailure(
  ctx: BackboneExecutionContext,
  error: unknown,
  target: EntityErrorTarget,
  parentIndex: number,
): void {
  const parent = target.parents[parentIndex]!;
  for (const gatewayPath of gatewayPathsOf(ctx, target, parent)) {
    pushMergeFailureErrors(
      ctx,
      error,
      gatewayPath,
      target.selectionSet,
      runtimeTypeNameOf(parent),
      target.leafKeySelection,
    );
  }
}

/** Report an error that failed the whole request on every parent it asked for. */
export function pushEntityRequestFailure(
  ctx: BackboneExecutionContext,
  error: unknown,
  targets: readonly EntityErrorTarget[],
): void {
  for (const target of targets) {
    for (let i = 0; i < target.parents.length; i++) {
      if (target.parentKeyIndex[i]! >= 0) {
        pushEntityFailure(ctx, error, target, i);
      }
    }
  }
}

/**
 * Requested fields that an error can belong to when its entity is unknown. Each
 * entry holds every response path of one field of one requested entity.
 */
function candidateFields(
  ctx: BackboneExecutionContext,
  targets: readonly EntityErrorTarget[],
  suffix: ReadonlyArray<string | number>,
): Path[][] {
  const candidates = new Map<string, Path[]>();
  for (const target of targets) {
    const [field, ...rest] = restoreMergeFieldErrorPath(suffix, target.fieldAliasRestore);
    for (let i = 0; i < target.parents.length; i++) {
      const localKeyIndex = target.parentKeyIndex[i]!;
      if (localKeyIndex < 0) {
        continue;
      }
      const parent = target.parents[i]!;
      const gatewayPaths = gatewayPathsOf(ctx, target, parent);
      for (const leaf of leafKeysFromSelection(
        target.leafKeySelection,
        ctx.schema,
        runtimeTypeNameOf(parent),
        ctx,
      )) {
        if (field != null && leaf !== field) {
          continue;
        }
        const id = `${target.keyOffset + localKeyIndex}.${leaf}`;
        const paths = candidates.get(id) ?? [];
        candidates.set(id, paths);
        for (const gatewayPath of gatewayPaths) {
          paths.push([...gatewayPath, leaf, ...rest]);
        }
      }
    }
  }
  // Outer fields first: a failed outer field can hide the errors below it.
  return [...candidates.values()].sort((a, b) => a[0]!.length - b[0]!.length);
}

/**
 * Report an error whose entity is unknown. A field that is the only candidate
 * gets it. Otherwise the error stays without a path, because the subgraph path
 * would name the merge field instead of a client field.
 */
function pushUnownedError(
  ctx: BackboneExecutionContext,
  error: GraphQLError,
  targets: readonly EntityErrorTarget[],
  suffix: ReadonlyArray<string | number>,
  /** False when the raw row has no known consumer, even if one field remains. */
  assignSoleCandidate = true,
): void {
  const candidates = candidateFields(ctx, targets, suffix);
  if (assignSoleCandidate && suffix.length && candidates.length === 1) {
    for (const path of candidates[0]!) {
      ctx.errors.push(relocatedError(error, path));
    }
    return;
  }
  // `relocatedError` would keep the subgraph path when it gets no path.
  const unlocated = new GraphQLError(error.message, {
    nodes: error.nodes,
    source: error.source,
    positions: error.positions,
    originalError: error,
    extensions: error.extensions,
  });
  rememberErrorSites(ctx, unlocated, () => candidates.map(paths => paths[0]!));
  ctx.errors.push(unlocated);
}

/** One group of errors from a batch response, with the members they can belong to. */
export type BatchErrorGroup = {
  errors: readonly GraphQLError[];
  fieldName: string;
  aliasIndices?: readonly number[];
  rawToKeyIndices: Map<number, number[]> | null;
};

/**
 * Move each error group of a batch response to the client's paths. A group can
 * be limited to some members. A group whose paths start with a list alias has
 * no known row, so those errors get no entity.
 */
export function pushBatchErrorGroups(
  ctx: BackboneExecutionContext,
  errorGroups: readonly BatchErrorGroup[],
  prepared: readonly EntityErrorTarget[],
  failedKeyIndices: Set<number>,
): void {
  for (const group of errorGroups) {
    const targets = group.aliasIndices?.map(i => prepared[i]!) ?? prepared;
    pushEntityErrors(
      ctx,
      group.errors,
      group.fieldName,
      targets,
      group.rawToKeyIndices,
      failedKeyIndices,
    );
  }
}

/**
 * Move the errors of an entity request from the merge field (`_entities.0.name`)
 * to the client's response paths. Every entity fetch reports through here.
 */
export function pushEntityErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[],
  mergeField: string,
  targets: readonly EntityErrorTarget[],
  /** From `applyValuesFromResultsOnce`; null when rows are in key order. */
  rawToKeyIndices: Map<number, number[]> | null,
  /** Collects the keys whose whole entity failed with a reported error. */
  failedKeyIndices?: Set<number>,
): void {
  let sites: Path[] | undefined;
  for (const error of errors) {
    const path = error.path;
    if (!path?.length || path[0] !== mergeField) {
      rememberErrorSites(
        ctx,
        error,
        () => (sites ??= candidateFields(ctx, targets, []).map(paths => paths[0]!)),
      );
      ctx.errors.push(error);
      continue;
    }
    const rawIndex = path[1];
    if (rawIndex == null) {
      pushEntityRequestFailure(ctx, error, targets);
      continue;
    }
    if (typeof rawIndex !== 'number') {
      pushUnownedError(ctx, error, targets, path.slice(1));
      continue;
    }
    const suffix = path.slice(2);
    let owned = false;
    for (const keyIndex of rawToKeyIndices == null
      ? [rawIndex]
      : (rawToKeyIndices.get(rawIndex) ?? [])) {
      for (const target of targets) {
        const localKeyIndex = keyIndex - target.keyOffset;
        if (localKeyIndex < 0) {
          continue;
        }
        for (const i of parentIndicesOf(target, localKeyIndex)) {
          owned = true;
          if (!suffix.length) {
            pushEntityFailure(ctx, error, target, i);
            failedKeyIndices?.add(keyIndex);
            continue;
          }
          const clientSuffix = restoreMergeFieldErrorPath(suffix, target.fieldAliasRestore);
          for (const gatewayPath of gatewayPathsOf(ctx, target, target.parents[i]!)) {
            ctx.errors.push(relocatedError(error, [...gatewayPath, ...clientSuffix]));
          }
        }
      }
    }
    if (!owned) {
      // A mapped row with no consumer is not the remaining entity.
      const assignSoleCandidate =
        rawToKeyIndices == null || (rawToKeyIndices.get(rawIndex)?.length ?? 0) > 0;
      pushUnownedError(ctx, error, targets, suffix, assignSoleCandidate);
    }
  }
}
