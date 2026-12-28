import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isSpecifiedScalarType,
  Kind,
  typeFromAST,
  visit,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import { isLocalField } from '../localFields.js';
import type { QueryPlanExecution, QueryPlanNode } from '../types.js';
import type { ProjectionObjectPlan, ProjectionPlan, ProjectionSel } from './projection/types.js';

/**
 * Custom scalars (Upload, Date, Count, …) may need gateway coerce before the
 * hop. Passthrough forwards request.variables as-is, so those stay on the
 * normal dual-bag path. Built-in scalars/enums/input objects are fine.
 */
function hasCustomScalarVariables(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
): boolean {
  const defs = operation.variableDefinitions;
  if (defs == null || defs.length === 0) {
    return false;
  }
  for (const def of defs) {
    const inputType = typeFromAST(schema, def.type);
    if (inputType == null) {
      continue;
    }
    const named = getNamedType(inputType);
    if (isScalarType(named) && !isSpecifiedScalarType(named)) {
      return true;
    }
  }
  return false;
}

/**
 * True when gateway projection would do more than an identity copy: non-null
 * bubbling, abstract resolveType, or serialize callbacks. Those need stitch
 * finalize; raw subgraph results are not safe to return as-is.
 */
function projectionNeedsGatewayWalk(
  plan: ProjectionObjectPlan,
  seen: Set<ProjectionObjectPlan>,
): boolean {
  if (seen.has(plan)) {
    return false;
  }
  seen.add(plan);
  for (const sel of plan.selections) {
    if (projectionSelNeedsGatewayWalk(sel, seen)) {
      return true;
    }
  }
  return false;
}

function projectionSelNeedsGatewayWalk(
  sel: ProjectionSel,
  seen: Set<ProjectionObjectPlan>,
): boolean {
  if (sel.kind === 'fragment') {
    for (const child of sel.selections) {
      if (projectionSelNeedsGatewayWalk(child, seen)) {
        return true;
      }
    }
    return false;
  }
  const meta = sel.meta;
  if (meta.isNonNull) {
    return true;
  }
  if (meta.listItemNullable.some(nullable => nullable === false)) {
    return true;
  }
  if (meta.typeKind === 'interface' || meta.typeKind === 'union' || meta.callbackPath) {
    return true;
  }
  if (sel.abstractChildren != null && projectionNeedsGatewayWalk(sel.abstractChildren, seen)) {
    return true;
  }
  if (sel.childrenByType != null) {
    for (const child of Object.values(sel.childrenByType)) {
      if (projectionNeedsGatewayWalk(child, seen)) {
        return true;
      }
    }
  }
  return false;
}

function fetchAllowsPassthrough(node: QueryPlanNode): Subschema | undefined {
  if (node.kind !== 'Fetch') {
    return undefined;
  }
  if (node.continue != null) {
    return undefined;
  }
  if (node.entityTypeName != null) {
    return undefined;
  }
  if (node.resolveToWrite != null) {
    return undefined;
  }
  if (node.contextArguments != null && node.contextArguments.length > 0) {
    return undefined;
  }
  if (node.delegatedDocument != null) {
    return undefined;
  }
  if (node.subschema.transforms != null && node.subschema.transforms.length > 0) {
    return undefined;
  }
  return node.subschema;
}

/**
 * True when the client selects a gateway field that `schema` does not have. The
 * plan has no node for it when a literal `@skip(if: true)` or
 * `@include(if: false)` removes it, but the forwarded document would still name
 * it and the subschema would reject the request.
 */
function selectsGatewayField(
  selectionSet: SelectionSetNode,
  type: GraphQLNamedType | undefined,
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  localFields: Map<string, Set<string>>,
): boolean {
  return selectionSet.selections.some(sel => {
    if (sel.kind === Kind.FIELD) {
      if (!isObjectType(type) && !isInterfaceType(type)) {
        return false;
      }
      const field = type.getFields()[sel.name.value];
      if (field == null) {
        return isLocalField(localFields, type.name, sel.name.value);
      }
      return (
        sel.selectionSet != null &&
        selectsGatewayField(
          sel.selectionSet,
          getNamedType(field.type),
          schema,
          fragments,
          localFields,
        )
      );
    }
    const fragment = sel.kind === Kind.INLINE_FRAGMENT ? sel : fragments[sel.name.value];
    if (fragment == null) {
      return false;
    }
    const condition = fragment.typeCondition?.name.value;
    return selectsGatewayField(
      fragment.selectionSet,
      condition == null ? type : schema.getType(condition),
      schema,
      fragments,
      localFields,
    );
  });
}

/**
 * Plan-time: entire operation is root Fetch(es) to one transform-free
 * subschema, query-only, and gateway projection would be an identity copy.
 */
export function detectPassthroughSubschema(
  schema: GraphQLSchema,
  execution: QueryPlanExecution,
  operation: OperationDefinitionNode,
  projection: ProjectionPlan | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  localFields: Map<string, Set<string>> | undefined,
): Subschema | undefined {
  if (operation.operation !== 'query') {
    return undefined;
  }
  if (execution.subscription != null) {
    return undefined;
  }
  if (execution.branches != null) {
    return undefined;
  }
  if (execution.continuePlan != null && execution.continuePlan.nodes.length > 0) {
    return undefined;
  }
  if (hasCustomScalarVariables(schema, operation)) {
    return undefined;
  }
  if (projection == null || projectionNeedsGatewayWalk(projection.root, new Set())) {
    return undefined;
  }

  const nodes = execution.nodes;
  if (nodes.length === 0) {
    return undefined;
  }

  let subschema: Subschema | undefined;
  for (const node of nodes) {
    const hop = fetchAllowsPassthrough(node);
    if (hop == null) {
      return undefined;
    }
    if (subschema == null) {
      subschema = hop;
    } else if (subschema !== hop) {
      return undefined;
    }
  }
  if (
    subschema != null &&
    localFields?.size &&
    selectsGatewayField(
      operation.selectionSet,
      getDefinedRootType(subschema.schema, operation.operation),
      subschema.schema,
      fragments,
      localFields,
    )
  ) {
    return undefined;
  }
  return subschema;
}

/**
 * Variable names referenced by the client operation and fragment definitions.
 * Passthrough omits unused request.variables keys so invalid unused values do
 * not change stitch's lazy-coerce product behavior.
 */
export function usedVariableNamesForDocument(
  document: DocumentNode,
  operation: OperationDefinitionNode,
): Set<string> {
  const used = new Set<string>();
  const addVars = {
    Variable(variable: { name: { value: string } }) {
      used.add(variable.name.value);
    },
  };
  // Selection + op directives only — variableDefinitions also contain Variable
  // nodes and must not count as "used".
  visit(operation.selectionSet, addVars);
  if (operation.directives != null) {
    for (const directive of operation.directives) {
      visit(directive, addVars);
    }
  }
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      visit(def.selectionSet, addVars);
      if (def.directives != null) {
        for (const directive of def.directives) {
          visit(directive, addVars);
        }
      }
    }
  }
  return used;
}

export function pickUsedRequestVariables(
  variables: Record<string, any> | undefined,
  used: ReadonlySet<string>,
): Record<string, any> | undefined {
  if (variables == null) {
    return undefined;
  }
  if (used.size === 0) {
    return undefined;
  }
  const out: Record<string, any> = Object.create(null);
  let wrote = false;
  for (const name of used) {
    if (Object.prototype.hasOwnProperty.call(variables, name) && variables[name] !== undefined) {
      out[name] = variables[name];
      wrote = true;
    }
  }
  return wrote ? out : undefined;
}
