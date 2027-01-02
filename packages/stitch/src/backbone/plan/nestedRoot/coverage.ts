import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import type { PathSegment, QueryPlanExecution, QueryPlanNode } from '../../types.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';

/** The response fields that the nodes of a plan write at one position. */
export interface PlannedFields {
  /** A resolver or `@resolveTo` returned this value, so its leaves are present. */
  resolved?: boolean;
  fields: Map<string, PlannedField[]>;
}

export interface PlannedField {
  /** Not set when only the path of an entity request shows that the field is there. */
  fieldName: string | undefined;
  /** Types that the parent object must all match. */
  parentTypes: readonly string[];
  value: PlannedFields;
}

const NO_TYPES: readonly string[] = [];

function addField(
  parent: PlannedFields,
  responseKey: string,
  fieldName: string | undefined,
  parentTypes: readonly string[],
): PlannedFields {
  let entries = parent.fields.get(responseKey);
  if (entries == null) {
    entries = [];
    parent.fields.set(responseKey, entries);
  }
  const existing = entries.find(
    entry => entry.fieldName === fieldName && entry.parentTypes.join() === parentTypes.join(),
  );
  if (existing != null) {
    return existing.value;
  }
  const value: PlannedFields = { fields: new Map() };
  entries.push({ fieldName, parentTypes, value });
  return value;
}

/** Keeps only the fields that the subgraph has, because only those are sent to it. */
function addSubgraphSelections(
  target: PlannedFields,
  selections: readonly SelectionNode[],
  type: GraphQLNamedType | undefined,
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  parentTypes: readonly string[],
): void {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      const field =
        isObjectType(type) || isInterfaceType(type)
          ? type.getFields()[selection.name.value]
          : undefined;
      if (field == null) {
        continue;
      }
      const value = addField(target, responseKeyOf(selection), selection.name.value, parentTypes);
      if (selection.selectionSet) {
        addSubgraphSelections(
          value,
          selection.selectionSet.selections,
          getNamedType(field.type),
          schema,
          fragments,
          NO_TYPES,
        );
      }
      continue;
    }
    const fragment =
      selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
    if (fragment == null) {
      continue;
    }
    const condition = fragment.typeCondition?.name.value;
    addSubgraphSelections(
      target,
      fragment.selectionSet.selections,
      condition != null ? schema.getType(condition) : type,
      schema,
      fragments,
      condition != null ? [...parentTypes, condition] : parentTypes,
    );
  }
}

function plannedFieldsAt(
  root: PlannedFields,
  path: readonly PathSegment[],
  node: QueryPlanNode,
): PlannedFields {
  let current = root;
  let depth = 0;
  for (const segment of path) {
    if (typeof segment === 'number') {
      continue;
    }
    const guards = node.ancestorTypeGuards?.filter(guard => guard.depth === depth);
    current = addField(
      current,
      segment,
      undefined,
      guards?.length ? guards.flatMap(guard => guard.types) : NO_TYPES,
    );
    depth++;
  }
  return current;
}

function addNode(
  root: PlannedFields,
  node: QueryPlanNode,
  fragments: Record<string, FragmentDefinitionNode>,
): void {
  const guards = node.parentTypeGuard ?? NO_TYPES;
  const addSelections = (
    path: readonly PathSegment[],
    subschema: Subschema,
    selections: readonly SelectionNode[],
    type: GraphQLNamedType | undefined,
    parentTypes: readonly string[],
  ) =>
    addSubgraphSelections(
      plannedFieldsAt(root, path, node),
      selections,
      type,
      subschema.transformedSchema,
      fragments,
      parentTypes,
    );
  const addResolved = (
    paths: readonly PathSegment[][] | undefined,
    responseKey: string,
    fieldName: string | undefined,
    parentTypeName: string | undefined,
  ) => {
    for (const path of paths ?? [[]]) {
      addField(
        plannedFieldsAt(root, path, node),
        responseKey,
        fieldName,
        path.length && parentTypeName != null ? [parentTypeName, ...guards] : guards,
      ).resolved = true;
    }
  };

  if (node.kind === 'Island') {
    addResolved(
      node.flattenPaths,
      responseKeyOf(node.fieldNode),
      node.fieldNode.name.value,
      node.parentTypeName,
    );
    return;
  }
  if (node.kind === 'BatchFetch') {
    for (const alias of node.aliases) {
      if (node.resolveToBatch != null) {
        addResolved(
          alias.flattenPaths,
          node.resolveToBatch.responseKey,
          node.resolveToBatch.clientFieldNode?.name.value,
          node.resolveToBatch.parentTypeName,
        );
        continue;
      }
      for (const path of alias.flattenPaths) {
        addSelections(
          path,
          node.subschema,
          alias.selectionSet.selections,
          node.subschema.transformedSchema.getType(alias.entityTypeName),
          [alias.entityTypeName, ...guards],
        );
      }
    }
    return;
  }
  if (node.resolveToWrite != null) {
    addResolved(
      node.flattenPaths,
      node.resolveToWrite.responseKey,
      node.resolveToWrite.clientFieldNode?.name.value,
      node.parentTypeName,
    );
    return;
  }
  if (node.entityTypeName != null) {
    for (const path of node.flattenPaths ?? []) {
      addSelections(
        path,
        node.subschema,
        node.selectionSet.selections,
        node.subschema.transformedSchema.getType(node.entityTypeName),
        [node.entityTypeName, ...guards],
      );
    }
    return;
  }
  const rootFields = node.rootFields ?? (node.rootField ? [node.rootField] : []);
  const { transformedSchema } = node.subschema;
  for (const rootField of rootFields) {
    const rootType = [transformedSchema.getQueryType(), transformedSchema.getMutationType()].find(
      type => type?.getFields()[rootField.name.value] != null,
    );
    addSelections([], node.subschema, [rootField], rootType ?? undefined, NO_TYPES);
  }
}

export function collectPlannedFields(
  plan: QueryPlanExecution,
  fragments: Record<string, FragmentDefinitionNode>,
): PlannedFields {
  const root: PlannedFields = { fields: new Map() };
  const executions = plan.branches ? [plan.branches.ifPlan, plan.branches.elsePlan] : [plan];
  for (const { nodes } of executions) {
    for (const node of nodes) {
      addNode(root, node, fragments);
    }
  }
  if (plan.subscription != null) {
    addField(root, plan.subscription.responseKey, undefined, NO_TYPES).resolved = true;
    for (const node of plan.continuePlan?.nodes ?? []) {
      addNode(root, node, fragments);
    }
  }
  return root;
}
