import type {
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLSchema,
  OperationDefinitionNode,
  SelectionSetNode,
} from 'graphql';
import { getNamedType, isAbstractType, isObjectType, Kind } from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import type { ProjectionPlan } from './plan/projection/types.js';
import type { QueryPlanVariableCoercers } from './plan/variableCoercers.js';
import { projectDataToOperation as projectData } from './project/projectData.js';
import { completedDataForQueryPlanPublish as completedData } from './project/publish.js';

export type { ProjectionPlan } from './plan/projection/types.js';
export { buildProjectionPlan } from './plan/projection/build.js';

/**
 * Project execution data down to the client operation selection set.
 * Drops planning-only fields such as unrequested `__typename`.
 * Mutates `result.data` (and `result.errors` when projection fails).
 */
export function projectDataToOperation(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
  contextValue?: any,
  preserveLocalRootLeaves = false,
  executionRoot?: unknown,
  projectionPlan?: ProjectionPlan,
  variableCoercers?: QueryPlanVariableCoercers,
  inPlaceWireProjection = false,
): void {
  projectData(
    schema,
    operation,
    fragments,
    variableValues,
    result,
    contextValue,
    preserveLocalRootLeaves,
    executionRoot,
    projectionPlan,
    variableCoercers,
    inPlaceWireProjection,
  );
}

export function completedDataForQueryPlanPublish(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
  projectionPlan?: ProjectionPlan,
): Record<string, unknown> | null | undefined {
  return completedData(schema, operation, fragments, variableValues, result, projectionPlan);
}

/** @internal test helper */
export function selectionHasAbstractTypes(
  schema: GraphQLSchema,
  selectionSet: SelectionSetNode,
  parentType: GraphQLObjectType,
  fragments: Record<string, FragmentDefinitionNode>,
  seen = new Set<string>(),
): boolean {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      if (!selection.selectionSet) {
        continue;
      }
      const field = parentType.getFields()[selection.name.value];
      if (!field) {
        continue;
      }
      const named = getNamedType(field.type);
      if (isAbstractType(named)) {
        return true;
      }
      if (isObjectType(named)) {
        const key = `${named.name}:${selection.name.value}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        if (selectionHasAbstractTypes(schema, selection.selectionSet, named, fragments, seen)) {
          return true;
        }
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const typeName = selection.typeCondition?.name.value;
      if (typeName) {
        const t = schema.getType(typeName);
        if (isAbstractType(t)) {
          return true;
        }
        if (
          isObjectType(t) &&
          selectionHasAbstractTypes(schema, selection.selectionSet, t, fragments, seen)
        ) {
          return true;
        }
      } else if (
        selectionHasAbstractTypes(schema, selection.selectionSet, parentType, fragments, seen)
      ) {
        return true;
      }
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      if (!fragment) {
        continue;
      }
      const t = schema.getType(fragment.typeCondition.name.value);
      if (isAbstractType(t)) {
        return true;
      }
      if (
        isObjectType(t) &&
        selectionHasAbstractTypes(schema, fragment.selectionSet, t, fragments, seen)
      ) {
        return true;
      }
    }
  }
  return false;
}
