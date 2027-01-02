import {
  getNamedType,
  isAbstractType,
  isCompositeType,
  isObjectType,
  isTypeSubTypeOf,
  Kind,
  type GraphQLNamedType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';
import type { PlannedFields } from './coverage.js';
import type { Fragments } from './document.js';
import { isFieldPlanned, plannedValuesOf } from './planned.js';
import { typesReachingQuery } from './schema.js';

export const nestedPathKey = (path: readonly string[]): string => JSON.stringify(path);

/** Finds the fields below a nested `Query` that `planned` does not load. */
export function collectMissingFields(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Fragments,
  planned: PlannedFields,
): Map<string, Set<string>> {
  const queryType = schema.getQueryType();
  const reaching = typesReachingQuery(schema);
  const missing = new Map<string, Set<string>>();
  const walk = (
    selections: readonly SelectionNode[],
    parentType: GraphQLNamedType,
    path: readonly string[],
    values: readonly PlannedFields[],
  ) => {
    if (isAbstractType(parentType)) {
      for (const type of schema.getPossibleTypes(parentType)) {
        if (reaching.has(type)) {
          walk(selections, type, path, values);
        }
      }
      return;
    }
    if (!isObjectType(parentType)) {
      return;
    }
    for (const selection of selections) {
      if (isUnconditionallyOmittedByDirectives(selection.directives)) {
        continue;
      }
      if (selection.kind !== Kind.FIELD) {
        const fragment =
          selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
        if (fragment == null) {
          continue;
        }
        const condition =
          fragment.typeCondition && schema.getType(fragment.typeCondition.name.value);
        if (
          condition != null &&
          !(isCompositeType(condition) && isTypeSubTypeOf(schema, parentType, condition))
        ) {
          continue;
        }
        walk(fragment.selectionSet.selections, parentType, path, values);
        continue;
      }
      const responseKey = responseKeyOf(selection);
      if (
        path.length &&
        parentType === queryType &&
        !isFieldPlanned(schema, fragments, selection, parentType, values)
      ) {
        const key = nestedPathKey(path);
        const responseKeys = missing.get(key) ?? new Set();
        missing.set(key, responseKeys.add(responseKey));
        continue;
      }
      const field = parentType.getFields()[selection.name.value];
      if (field != null && selection.selectionSet) {
        const type = getNamedType(field.type);
        if (reaching.has(type)) {
          walk(
            selection.selectionSet.selections,
            type,
            [...path, responseKey],
            plannedValuesOf(schema, values, parentType, selection),
          );
        }
      }
    }
  };
  walk(
    operation.selectionSet.selections,
    getDefinedRootType(schema, operation.operation),
    [],
    [planned],
  );
  return missing;
}
