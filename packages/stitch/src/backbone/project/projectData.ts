import type { FragmentDefinitionNode, GraphQLSchema, OperationDefinitionNode } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT } from '@graphql-tools/delegate';
import type { ExecutionResult } from '@graphql-tools/utils';
import { LOCAL_ROOT_LEAF_KEYS } from '../execute/symbols.js';
import { buildProjectionPlan as buildProjectionPlanImport } from '../plan/projection/build.js';
import { collectProjectionFields as collectProjectionFieldsImport } from '../plan/projection/collect.js';
import type { ProjectionPlan } from '../plan/projection/types.js';
import type { QueryPlanVariableCoercers } from '../plan/variableCoercers.js';
import {
  pushNonNullMissError as pushNonNullMissErrorImport,
  pushProjectionError as pushProjectionErrorImport,
} from './errors.js';
import {
  childResponsePath as childResponsePathImport,
  noteMissedNonNullField as noteMissedNonNullFieldImport,
  ROOT_RESPONSE_PATH,
} from './paths.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue as projectPlannedValueImport } from './walkValue.js';

const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const pushNonNullMissError = pushNonNullMissErrorImport;
const pushProjectionError = pushProjectionErrorImport;
const childResponsePath = childResponsePathImport;
const noteMissedNonNullField = noteMissedNonNullFieldImport;
const projectPlannedValue = projectPlannedValueImport;
const collectProjectionFields = collectProjectionFieldsImport;
const buildProjectionPlan = buildProjectionPlanImport;

type ProjectOnceResult = {
  projected: Record<string, any>;
  nonNullRootNulled: boolean;
  projectedLocalLeafKeys: Set<string> | undefined;
  missedNonNullField: boolean;
  needsPathPass: boolean;
};

function projectOnce(
  walkCtx: ProjectionWalkCtx,
  data: Record<string, any>,
  preserveLocalRootLeaves: boolean,
  trackPaths: boolean,
): ProjectOnceResult {
  walkCtx.trackPaths = trackPaths;
  walkCtx.missedNonNullField = false;
  walkCtx.needsPathPass = false;
  const fields = collectProjectionFields(
    walkCtx.projection.root,
    walkCtx.variableValues,
    walkCtx.variableCoercers,
  );
  // Plain `{}` (gateway #2816): V8 fast properties on the projected response.
  const projected: Record<string, any> = {};
  const localRootLeafKeys =
    data != null && typeof data === 'object'
      ? ((data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined)
      : undefined;
  const projectedLocalLeafKeys = localRootLeafKeys?.size ? new Set<string>() : undefined;
  let nonNullRootNulled = false;
  const rootType = walkCtx.projection.root.objectType;
  // Wire first pass (!trackPaths): skip path-array allocation (gateway
  // #2816-style). Errors re-project with trackPaths and full paths. A function
  // field or resolveType/isTypeOf callback also re-projects with paths, and
  // only that pass invokes the callback.
  const rootPath = trackPaths ? ROOT_RESPONSE_PATH : null;

  for (const field of fields) {
    if (!Object.hasOwn(data, field.responseKey)) {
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
    // Root-bag stamp: primitives cannot carry OBJECT_SUBSCHEMA. Per-value stamp
    // walks (CR) cost more than they buy on the federation hot cell.
    const fromSubgraph =
      data != null &&
      typeof data === 'object' &&
      (data as any)[OBJECT_SUBSCHEMA_SYMBOL] !== undefined &&
      !localRootLeafKeys?.has(field.responseKey);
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
    needsPathPass: walkCtx.needsPathPass,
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
  variableCoercers?: QueryPlanVariableCoercers,
  /**
   * When true with wire mode: mutate execute objects in place. Caller must
   * ensure the stitch plan has no `@resolveTo` / `@fromContext` nodes.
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
    variableCoercers,
    result,
    contextValue,
    operation,
    executionRoot,
    projection,
    trackPaths: false,
    missedNonNullField: false,
    needsPathPass: false,
    functionFieldCache: new Map(),
    // Root-proxy (`preserveLocalRootLeaves`) still lets graphql-js complete
    // nested nullability; only the direct executor owns final wire errors.
    enforceNonNullMisses: !preserveLocalRootLeaves,
    wireMode,
    // An object can be visited twice when one entity is in the result twice. The
    // second visit would not find the internal names the first one replaced.
    inPlaceWire: wireMode && inPlaceWireProjection && projection.clientResponseKeys == null,
  };

  let outcome = projectOnce(walkCtx, data, preserveLocalRootLeaves, false);
  if (outcome.missedNonNullField || outcome.needsPathPass) {
    // Drop any errors the no-path walk may have pushed; keep upstream only.
    if (result.errors != null) {
      (result.errors as { length: number }).length = errorsBaseline;
      if (errorsBaseline === 0) {
        delete (result as { errors?: unknown }).errors;
      }
    }
    outcome = projectOnce(walkCtx, data, preserveLocalRootLeaves, true);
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
