import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';
import { evaluateRunIf } from '../runIf.js';
import type { StitchHydrateSelection } from '../types.js';

function fragmentApplies(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  const condition = schema.getType(typeConditionName);
  if (condition == null) {
    return false;
  }
  if (condition === concreteType) {
    return true;
  }
  if (isObjectType(concreteType)) {
    return isAbstractType(condition) && schema.isSubType(condition, concreteType);
  }
  return (
    isInterfaceType(condition) && concreteType.getInterfaces().some(i => i.name === condition.name)
  );
}

function mergeComposite(existing: FieldNode, next: FieldNode): FieldNode {
  if (existing.selectionSet == null) {
    return next;
  }
  if (next.selectionSet == null) {
    return existing;
  }
  return {
    ...existing,
    selectionSet: {
      ...existing.selectionSet,
      selections: [...existing.selectionSet.selections, ...next.selectionSet.selections],
    },
  };
}

export function collectHydrateFields(
  program: readonly StitchHydrateSelection[],
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
  schema: GraphQLSchema,
  variableValues: { readonly [name: string]: unknown },
  variableDefaults: { readonly [name: string]: unknown } | undefined,
  compositeOnly: boolean,
): FieldNode[] {
  const into = new Map<string, FieldNode>();
  const visited = new Set<string>();
  const walk = (selections: readonly StitchHydrateSelection[]): void => {
    for (const selection of selections) {
      if (!evaluateRunIf(selection.gate, variableValues, variableDefaults)) {
        continue;
      }
      if (selection.kind === 'fragment') {
        if (selection.fragName) {
          if (visited.has(selection.fragName)) {
            continue;
          }
          visited.add(selection.fragName);
        }
        if (!fragmentApplies(schema, selection.typeCondition, concreteType)) {
          continue;
        }
        walk(selection.children ?? []);
        continue;
      }
      if (compositeOnly && !selection.composite) {
        continue;
      }
      const existing = into.get(selection.responseKey);
      if (existing == null) {
        into.set(selection.responseKey, selection.fieldNode);
      } else if (compositeOnly) {
        into.set(selection.responseKey, mergeComposite(existing, selection.fieldNode));
      }
    }
  };
  walk(program);
  return [...into.values()];
}
