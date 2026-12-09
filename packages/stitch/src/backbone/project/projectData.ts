import type { FragmentDefinitionNode, GraphQLSchema, OperationDefinitionNode } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import type { ExecutionResult } from '@graphql-tools/utils';
import { LOCAL_ROOT_LEAF_KEYS } from '../execute/symbols.js';
import { buildProjectionPlan } from '../plan/projection/build.js';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type { ProjectionPlan } from '../plan/projection/types.js';
import { pushProjectionError } from './errors.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

/**
 * Project execution data down to the client operation selection set.
 * Walks a prebuilt {@link ProjectionPlan} (built once during stitch plan).
 * Mutates `result.data` (and `result.errors` when projection fails).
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
): void {
  const data = result.data as Record<string, any> | null | undefined;
  if (data == null) {
    return;
  }
  const projection = projectionPlan ?? buildProjectionPlan(schema, operation, fragments);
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
  };
  const fields = collectProjectionFields(projection.root, variableValues, variableDefaults);
  const projected = Object.create(null);
  const localRootLeafKeys =
    data != null && typeof data === 'object'
      ? ((data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined)
      : undefined;
  const projectedLocalLeafKeys = localRootLeafKeys?.size ? new Set<string>() : undefined;
  let nonNullRootNulled = false;
  const rootType = projection.root.objectType;

  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(data, field.responseKey)) {
      continue;
    }
    const raw = data[field.responseKey];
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
    const fromSubgraph =
      data != null &&
      typeof data === 'object' &&
      OBJECT_SUBSCHEMA_SYMBOL in data &&
      !localRootLeafKeys?.has(field.responseKey);
    try {
      projected[field.responseKey] = projectPlannedValue(
        walkCtx,
        field,
        raw,
        fromSubgraph,
        data,
        [field.responseKey],
        rootType,
      );
    } catch (err) {
      projected[field.responseKey] = null;
      if (field.meta.isNonNull) {
        nonNullRootNulled = true;
      }
      pushProjectionError(result, err, field.fieldNodes, [field.responseKey]);
    }
  }
  if (projectedLocalLeafKeys?.size) {
    Object.defineProperty(projected, LOCAL_ROOT_LEAF_KEYS, {
      value: projectedLocalLeafKeys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  result.data = nonNullRootNulled ? null : projected;
}
