import { GraphQLError, type SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { relocatedError } from '@graphql-tools/utils';
import { restoreMergeFieldErrorPath, type MergeFieldAliasRestore } from '../mergeEntry.js';
import type { BackboneExecutionContext, PathSegment, StitchLeafKeyNode } from '../types.js';
import { matchEntityParent } from './batchFetchNode.js';
import { collectEntitiesAtPathWithPaths, type ParentWithGatewayPath } from './entitiesAtPath.js';
import { pushMergeFailureErrors } from './errors.js';
import {
  abortLostMutation,
  discardField,
  failedInputsOf,
  rememberFailedFields,
} from './failedFields.js';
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

function runtimeTypeNameOf(parent: Record<string, any>): string | undefined {
  return typeof parent.__typename === 'string' ? parent.__typename : undefined;
}

function leavesOf(
  ctx: BackboneExecutionContext,
  target: EntityErrorTarget,
  parent: Record<string, any>,
): string[] {
  // A key can be selected twice: by the client and for a later fetch.
  return [
    ...new Set(
      leafKeysFromSelection(target.leafKeySelection, ctx.schema, runtimeTypeNameOf(parent)),
    ),
  ];
}

/** Report `error` on each requested field of one parent, at each of its paths. */
export function pushEntityFailure(
  ctx: BackboneExecutionContext,
  error: unknown,
  target: EntityErrorTarget,
  parentIndex: number,
): void {
  const parent = target.parents[parentIndex]!;
  rememberFailedFields(ctx, parent, leavesOf(ctx, target, parent), error);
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

/** Report `error` on one field of a parent, at each path of the parent. */
function pushFieldFailure(
  ctx: BackboneExecutionContext,
  error: unknown,
  target: EntityErrorTarget,
  parent: Record<string, any>,
  leaf: string,
): void {
  rememberFailedFields(ctx, parent, [leaf], error);
  for (const gatewayPath of gatewayPathsOf(ctx, target, parent)) {
    pushMergeFailureErrors(ctx, error, gatewayPath, target.selectionSet, undefined, [
      { key: leaf },
    ]);
  }
}

function errorPathsSince(ctx: BackboneExecutionContext, firstError: number): Path[] {
  return (ctx.errors as GraphQLError[]).slice(firstError).map(({ path }) => [...(path ?? [])]);
}

/** Report an error that failed the whole request on every parent it asked for. */
export function pushEntityRequestFailure(
  ctx: BackboneExecutionContext,
  error: unknown,
  targets: readonly EntityErrorTarget[],
): void {
  const firstError = ctx.errors.length;
  for (const target of targets) {
    for (let i = 0; i < target.parents.length; i++) {
      if (target.parentKeyIndex[i]! >= 0) {
        pushEntityFailure(ctx, error, target, i);
      }
    }
  }
  abortLostMutation(ctx, errorPathsSince(ctx, firstError));
}

/**
 * A response without entities failed every requested field. Its errors are
 * reported by the caller; here later fetches learn what they cannot use.
 */
function rememberFailedResponse(
  ctx: BackboneExecutionContext,
  error: GraphQLError,
  targets: readonly EntityErrorTarget[],
): void {
  for (const target of targets) {
    for (const [i, parent] of target.parents.entries()) {
      if (target.parentKeyIndex[i]! >= 0) {
        rememberFailedFields(ctx, parent, leavesOf(ctx, target, parent), error);
      }
    }
  }
  if (ctx.operation.operation === 'mutation') {
    abortLostMutation(ctx, candidateFields(ctx, targets, []).flat());
  }
}

/**
 * Report the fields of one parent whose input was lost in an earlier failed
 * request. They get the error of that request. Returns true when no field is
 * left, so that the parent must not be requested.
 */
export function pushFailedInputs(
  ctx: BackboneExecutionContext,
  target: EntityErrorTarget,
  parentIndex: number,
  subschema: Subschema,
  mergeKeyNames: readonly string[] | undefined,
): boolean {
  if (ctx.failedFields == null) {
    return false;
  }
  const parent = target.parents[parentIndex]!;
  const leaves = leavesOf(ctx, target, parent);
  const failed = failedInputsOf(
    ctx,
    parent,
    subschema,
    target.entityTypeName,
    target.selectionSet,
    leaves,
    mergeKeyNames,
  );
  if (failed == null) {
    return false;
  }
  const firstError = ctx.errors.length;
  const partly = failed.size < leaves.length;
  const reported = ctx.failedFields.byParent.get(parent);
  for (const [leaf, error] of failed) {
    // A fetch also selects its own key, which has its error already.
    if (reported?.has(leaf)) {
      continue;
    }
    pushFieldFailure(ctx, error, target, parent, leaf);
    if (partly) {
      const paths = gatewayPathsOf(ctx, target, parent).map(path => [...path, leaf]);
      discardField(ctx, parent, leaf, paths);
    }
  }
  abortLostMutation(ctx, errorPathsSince(ctx, firstError));
  return !partly;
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
): void {
  const candidates = candidateFields(ctx, targets, suffix);
  if (suffix.length && candidates.length === 1) {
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
  /** Value of the merge field. Without one, every requested field failed. */
  entities: unknown,
  /** Collects the keys whose whole entity failed with a reported error. */
  failedKeyIndices?: Set<number>,
): void {
  let sites: Path[] | undefined;
  let failedResponse: GraphQLError | undefined;
  for (const error of errors) {
    const path = error.path;
    if (entities == null) {
      failedResponse ??= error;
    }
    if (!path?.length || path[0] !== mergeField) {
      rememberErrorSites(
        ctx,
        error,
        () =>
          (sites ??=
            entities == null
              ? candidateFields(ctx, targets, []).flat()
              : candidateFields(ctx, targets, []).map(paths => paths[0]!)),
        entities == null,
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
        for (let i = 0; i < target.parents.length; i++) {
          if (target.parentKeyIndex[i] !== localKeyIndex) {
            continue;
          }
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
      pushUnownedError(ctx, error, targets, suffix);
    }
  }
  if (failedResponse != null) {
    rememberFailedResponse(ctx, failedResponse, targets);
  }
}
