import {
  isLeafType,
  isNonNullType,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import { LOCAL_ROOT_LEAF_KEYS } from '../execute/symbols.js';
import { buildProjectionPlan as buildProjectionPlanImport } from '../plan/projection/build.js';
import { collectProjectionFields as collectProjectionFieldsImport } from '../plan/projection/collect.js';
import type { ProjectionPlan } from '../plan/projection/types.js';
import { serializeGatewayInternalLeaf } from './leaf.js';

const collectProjectionFields = collectProjectionFieldsImport;
const buildProjectionPlan = buildProjectionPlanImport;

/**
 * Serialize preserved local Island root leaves for pubsub flush without mutating
 * the client `result` (root-proxy still lets graphql-js serialize once). Direct
 * executor projections already store wire values, so this returns `result.data`
 * unchanged when no {@link LOCAL_ROOT_LEAF_KEYS} remain.
 */
export function completedDataForQueryPlanPublish(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
  projectionPlan?: ProjectionPlan,
): Record<string, unknown> | null | undefined {
  const data = result.data as Record<string, any> | null | undefined;
  if (data == null) {
    return data;
  }
  const localKeys = (data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined;
  if (!localKeys?.size) {
    return data;
  }
  const plan = projectionPlan ?? buildProjectionPlan(schema, operation, fragments);
  const fields = collectProjectionFields(plan.root, variableValues);
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(data)) {
    out[key] = data[key];
  }
  for (const field of fields) {
    if (!localKeys.has(field.responseKey) || !Object.hasOwn(data, field.responseKey)) {
      continue;
    }
    if (
      (field.meta.typeKind !== 'leaf' && field.meta.typeKind !== 'enum') ||
      field.meta.outputType == null ||
      field.meta.leafType == null ||
      !isLeafType(field.meta.leafType)
    ) {
      continue;
    }
    try {
      out[field.responseKey] = serializeGatewayInternalLeaf(
        field.meta.outputType,
        data[field.responseKey],
      );
    } catch {
      out[field.responseKey] = null;
      if (field.meta.isNonNull || isNonNullType(field.meta.outputType)) {
        return null;
      }
    }
  }
  return out;
}
