import type { FragmentDefinitionNode, GraphQLSchema, OperationDefinitionNode } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import type { ExecutionResult } from '@graphql-tools/utils';
import { LOCAL_ROOT_LEAF_KEYS } from '../execute/symbols.js';
import { buildProjectionPlan } from '../plan/projection/build.js';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type { ProjectionPlan } from '../plan/projection/types.js';
import { pushNonNullMissError, pushProjectionError } from './errors.js';
import { childResponsePath, noteMissedNonNullField, ROOT_RESPONSE_PATH } from './paths.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

type ProjectOnceResult = {
  projected: Record<string, any>;
  nonNullRootNulled: boolean;
  projectedLocalLeafKeys: Set<string> | undefined;
  missedNonNullField: boolean;
};

function rootFieldFromSubgraph(
  data: Record<string, any>,
  raw: unknown,
  field: { responseKey: string; meta: { typeKind: string } },
  localRootLeafKeys: Set<string> | undefined,
): boolean {
  if (localRootLeafKeys?.has(field.responseKey)) {
    return false;
  }
  if (field.meta.typeKind === 'leaf' || field.meta.typeKind === 'enum') {
    return OBJECT_SUBSCHEMA_SYMBOL in data;
  }
  if (raw == null || typeof raw !== 'object') {
    return false;
  }
  if (Array.isArray(raw)) {
    for (const el of raw) {
      if (
        el != null &&
        typeof el === 'object' &&
        !Array.isArray(el) &&
        OBJECT_SUBSCHEMA_SYMBOL in el
      ) {
        return true;
      }
    }
    return false;
  }
  return OBJECT_SUBSCHEMA_SYMBOL in raw;
}

function projectOnce(
  walkCtx: ProjectionWalkCtx,
  data: Record<string, any>,
  preserveLocalRootLeaves: boolean,
  trackPaths: boolean,
): ProjectOnceResult {
  walkCtx.trackPaths = trackPaths;
  walkCtx.missedNonNullField = false;
  walkCtx.pendingInPlaceCommits.length = 0;
  const fields = collectProjectionFields(
    walkCtx.projection.root,
    walkCtx.variableValues,
    walkCtx.variableDefaults,
  );
  const projected = Object.create(null);
  const localRootLeafKeys =
    data != null && typeof data === 'object'
      ? ((data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined)
      : undefined;
  const projectedLocalLeafKeys = localRootLeafKeys?.size ? new Set<string>() : undefined;
  let nonNullRootNulled = false;
  const rootType = walkCtx.projection.root.objectType;
  // Always build response paths so resolveType/isTypeOf and function-field
  // memo see the real path on the first pass. trackPaths only gates errors.
  const rootPath = ROOT_RESPONSE_PATH;

  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(data, field.responseKey)) {
      if (field.meta.isNonNull && walkCtx.enforceNonNullMisses) {
        const fieldPath = childResponsePath(walkCtx, rootPath, field.responseKey);
        pushNonNullMissError(
          walkCtx,
          rootType?.name ?? 'Query',
          field.fieldName,
          field.fieldNodes,
          fieldPath,
        );
        nonNullRootNulled = true;
      }
      continue;
    }
    const raw = data[field.responseKey];
    if (raw === undefined && field.meta.isNonNull && walkCtx.enforceNonNullMisses) {
      const fieldPath = childResponsePath(walkCtx, rootPath, field.responseKey);
      pushNonNullMissError(
        walkCtx,
        rootType?.name ?? 'Query',
        field.fieldName,
        field.fieldNodes,
        fieldPath,
      );
      nonNullRootNulled = true;
      continue;
    }
    if (
      localRootLeafKeys?.has(field.responseKey) &&
      (field.meta.typeKind === 'leaf' || field.meta.typeKind === 'enum')
    ) {
      if (preserveLocalRootLeaves) {
        projected[field.responseKey] = raw;
        projectedLocalLeafKeys!.add(field.responseKey);
        continue;
      }
    }
    // Leaves: root-bag stamp (primitives cannot carry OBJECT_SUBSCHEMA).
    // Composites/lists: trust the value's own Fetch annotate stamp so Island
    // local composites under a stamped bag still serialize locally.
    const fromSubgraph = rootFieldFromSubgraph(data, raw, field, localRootLeafKeys);
    const fieldPath = childResponsePath(walkCtx, rootPath, field.responseKey);
    try {
      const projectedValue = projectPlannedValue(
        walkCtx,
        field,
        raw,
        fromSubgraph,
        data,
        fieldPath,
        rootType,
      );
      if (projectedValue == null && field.meta.isNonNull && walkCtx.enforceNonNullMisses) {
        pushNonNullMissError(
          walkCtx,
          rootType?.name ?? 'Query',
          field.fieldName,
          field.fieldNodes,
          fieldPath,
        );
        nonNullRootNulled = true;
        projected[field.responseKey] = null;
      } else {
        projected[field.responseKey] = projectedValue;
      }
    } catch (err) {
      projected[field.responseKey] = null;
      if (field.meta.isNonNull) {
        nonNullRootNulled = true;
        if (!trackPaths) {
          noteMissedNonNullField(walkCtx);
        }
      }
      pushProjectionError(walkCtx, err, field.fieldNodes, fieldPath);
    }
  }

  return {
    projected,
    nonNullRootNulled,
    projectedLocalLeafKeys,
    missedNonNullField: walkCtx.missedNonNullField,
  };
}

/**
 * Project execution data down to the client operation selection set.
 * Walks a prebuilt {@link ProjectionPlan} (built once during stitch plan).
 * Mutates `result.data` (and `result.errors` when projection fails).
 *
 * Happy path defers pushing path-qualified errors. When a non-null miss (or
 * other path-needing projection error) occurs, re-projects once with
 * trackPaths so error locations are emitted without double-pushing. Response
 * paths are still built on the first pass for resolveType and function-field
 * memoization.
 */
export function projectDataToOperation(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
  /** Optional gateway context for function-valued field resolution. */
  contextValue?: any,
  /**
   * When true (root-proxy path), keep local Island root leaves gateway-internal
   * so graphql-js can serialize once. Direct executor clients pass false and
   * receive already-serialized wire values.
   */
  preserveLocalRootLeaves = false,
  /** Execution root (`execute` rootValue / published subscription envelope). */
  executionRoot?: unknown,
  /** Prebuilt projection plan; built on demand when omitted. */
  projectionPlan?: ProjectionPlan,
  variableDefaults?: Record<string, any>,
  /**
   * When true with wire mode: mutate execute objects in place. Caller must
   * ensure the stitch plan has no `@resolveTo` / `@fromContext` hops.
   */
  inPlaceWireProjection = false,
): void {
  const data = result.data as Record<string, any> | null | undefined;
  if (data == null) {
    return;
  }
  const projection = projectionPlan ?? buildProjectionPlan(schema, operation, fragments);
  const errorsBaseline = result.errors?.length ?? 0;
  // Direct backbone (`preserveLocalRootLeaves=false`): wireMode skips annotation
  // copy / extras. Root-proxy keeps full ExternalObject-preserving walk.
  const wireMode = !preserveLocalRootLeaves;
  const walkCtx: ProjectionWalkCtx = {
    schema,
    fragments,
    variableValues,
    variableDefaults,
    result,
    contextValue,
    operation,
    executionRoot,
    projection,
    trackPaths: false,
    missedNonNullField: false,
    functionFieldCache: new Map(),
    resolveTypeCache: new Map(),
    leafSerializeCache: new Map(),
    pendingInPlaceCommits: [],
    // Root-proxy (`preserveLocalRootLeaves`) still lets graphql-js complete
    // nested nullability; only the direct executor owns final wire errors.
    enforceNonNullMisses: !preserveLocalRootLeaves,
    wireMode,
    inPlaceWire: wireMode && inPlaceWireProjection,
  };

  let outcome = projectOnce(walkCtx, data, preserveLocalRootLeaves, false);
  if (outcome.missedNonNullField) {
    // Discard deferred in-place writes so the retry sees pristine source.
    walkCtx.pendingInPlaceCommits.length = 0;
    // Drop any errors the no-path walk may have pushed; keep upstream only.
    if (result.errors != null) {
      (result.errors as { length: number }).length = errorsBaseline;
      if (errorsBaseline === 0) {
        delete (result as { errors?: unknown }).errors;
      }
    }
    outcome = projectOnce(walkCtx, data, preserveLocalRootLeaves, true);
  } else {
    for (const commit of walkCtx.pendingInPlaceCommits) {
      commit();
    }
    walkCtx.pendingInPlaceCommits.length = 0;
  }

  if (outcome.projectedLocalLeafKeys?.size) {
    Object.defineProperty(outcome.projected, LOCAL_ROOT_LEAF_KEYS, {
      value: outcome.projectedLocalLeafKeys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  result.data = outcome.nonNullRootNulled ? null : outcome.projected;
}
