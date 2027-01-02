import {
  doTypesOverlap,
  getNamedType,
  isCompositeType,
  isInterfaceType,
  isObjectType,
  Kind,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import { memoReusedResponseNames } from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldResponseKey } from './fetchKeys.js';

/** Field and arguments, which decide the value a response name stands for. */
export function fieldValueKey(field: FieldNode): string {
  const args = field.arguments?.map(arg => `${arg.name.value}:${print(arg.value)}`).sort();
  return `${field.name.value}(${args?.join() ?? ''})`;
}

/**
 * Response names that stand for different fields or arguments on one type in
 * different places of the operation, such as `x: title` and `x: label`.
 */
function findReusedResponseNames(
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
): ReadonlySet<string> {
  const reused = new Set<string>();
  const usesByName = new Map<string, Array<{ value: string; parent: GraphQLCompositeType }>>();
  const visitedFragments = new Set<string>();
  const collect = (selectionSet: SelectionSetNode, parent: GraphQLCompositeType) => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        const responseName = fieldResponseKey(selection);
        const value = fieldValueKey(selection);
        let uses = usesByName.get(responseName);
        if (uses == null) {
          usesByName.set(responseName, (uses = []));
        }
        if (!uses.some(use => use.value === value && use.parent === parent)) {
          if (uses.some(use => use.value !== value && doTypesOverlap(schema, use.parent, parent))) {
            reused.add(responseName);
          }
          uses.push({ value, parent });
        }
        const field =
          isObjectType(parent) || isInterfaceType(parent)
            ? parent.getFields()[selection.name.value]
            : undefined;
        const fieldType = field && getNamedType(field.type);
        if (selection.selectionSet && isCompositeType(fieldType)) {
          collect(selection.selectionSet, fieldType);
        }
        continue;
      }
      const target =
        selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
      if (target == null) {
        continue;
      }
      if (target.kind === Kind.FRAGMENT_DEFINITION) {
        if (visitedFragments.has(target.name.value)) {
          continue;
        }
        visitedFragments.add(target.name.value);
      }
      const type = target.typeCondition && schema.getType(target.typeCondition.name.value);
      collect(target.selectionSet, isCompositeType(type) ? type : parent);
    }
  };
  collect(operation.selectionSet, getDefinedRootType(schema, operation.operation));
  return reused;
}

/** Shared fragments that selections spread, each read once at a response path. */
export type SharedNameUses = {
  fragments: Record<string, FragmentDefinitionNode>;
  seen: Set<string>;
};

/**
 * Add the uses of `names` in `selections` to `uses`, as response path, field and
 * arguments. Fields that `schema` does not have are ignored: planning can still
 * carry fields that another subgraph serves.
 */
export function collectReusedNameUses(
  schema: GraphQLSchema,
  parentTypeName: string,
  selections: readonly SelectionNode[],
  names: ReadonlySet<string>,
  uses: Set<string>,
  parentPath = '',
  shared?: SharedNameUses,
): void {
  const parent = schema.getType(parentTypeName);
  for (const selection of selections) {
    if (selection.kind === Kind.FRAGMENT_SPREAD && shared) {
      const name = selection.name.value;
      const fragment = shared.fragments[name];
      const key = `${parentPath}\0${name}`;
      if (fragment && !shared.seen.has(key)) {
        shared.seen.add(key);
        collectReusedNameUses(
          schema,
          fragment.typeCondition.name.value,
          fragment.selectionSet.selections,
          names,
          uses,
          parentPath,
          shared,
        );
      }
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      collectReusedNameUses(
        schema,
        selection.typeCondition?.name.value ?? parentTypeName,
        selection.selectionSet.selections,
        names,
        uses,
        parentPath,
        shared,
      );
      continue;
    }
    const field =
      selection.kind === Kind.FIELD && (isObjectType(parent) || isInterfaceType(parent))
        ? parent.getFields()[selection.name.value]
        : undefined;
    if (selection.kind !== Kind.FIELD || field == null) {
      continue;
    }
    const path = `${parentPath}.${fieldResponseKey(selection)}`;
    if (names.has(fieldResponseKey(selection))) {
      uses.add(`${path}:${fieldValueKey(selection)}`);
    }
    if (selection.selectionSet) {
      collectReusedNameUses(
        schema,
        getNamedType(field.type).name,
        selection.selectionSet.selections,
        names,
        uses,
        path,
        shared,
      );
    }
  }
}

/** {@link findReusedResponseNames} of the planned operation, computed once per plan. */
export function getReusedResponseNames(planCtx: PlanCtx): ReadonlySet<string> {
  return memoReusedResponseNames(planCtx, () =>
    findReusedResponseNames(planCtx.operation, planCtx.fragments, planCtx.schema),
  );
}
