import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { collectRequiresDeps } from './dependsOnCore.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { collectSelectedFieldNames, collectTopLevelFieldNames } from './requires.js';

function entityKeyFieldNames(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx: PlanCtx,
): Set<string> {
  const names = new Set<string>();
  if (!node.entityTypeName) {
    return names;
  }
  const merged = planCtx.stitchingInfo.mergedTypes[node.entityTypeName];
  for (const keySel of keySelectionSetsForSubschema(merged, node.subschema)) {
    for (const sel of keySel.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        names.add(sel.name.value);
      }
    }
  }
  return names;
}

type PrefetchDepNode =
  | Extract<PlanDraftNode, { kind: 'Fetch' }>
  | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
  | Extract<PlanDraftNode, { kind: 'Island' }>;

function nodeSelectsAny(node: PrefetchDepNode, names: ReadonlySet<string>): boolean {
  if (!names.size) {
    return false;
  }
  if (node.kind === 'Fetch') {
    const selected = collectSelectedFieldNames(node.selectionSet);
    for (const name of names) {
      if (selected.has(name)) {
        return true;
      }
    }
    return false;
  }
  if (node.kind === 'BatchFetch') {
    for (const alias of node.aliases) {
      const selected = collectSelectedFieldNames(alias.selectionSet);
      for (const name of names) {
        if (selected.has(name)) {
          return true;
        }
      }
    }
  }
  return false;
}

function fragmentAppliesToType(
  typeConditionName: string | undefined,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  if (!typeConditionName || typeConditionName === typeName) {
    return true;
  }
  const conditionType = schema.getType(typeConditionName);
  const currentType = schema.getType(typeName);
  if (!conditionType || !currentType) {
    return false;
  }
  if (isAbstractType(conditionType) && isObjectType(currentType)) {
    return schema.isSubType(conditionType, currentType);
  }
  return false;
}

function fragmentCanMatchType(
  typeConditionName: string | undefined,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  if (fragmentAppliesToType(typeConditionName, typeName, schema)) {
    return true;
  }
  if (!typeConditionName) {
    return true;
  }
  const currentType = schema.getType(typeName);
  const conditionType = schema.getType(typeConditionName);
  if (!currentType || !conditionType || !isAbstractType(currentType)) {
    return false;
  }
  return schema.getPossibleTypes(currentType).some(possible => {
    if (possible.name === typeConditionName) {
      return true;
    }
    return isAbstractType(conditionType) && schema.isSubType(conditionType, possible);
  });
}

function narrowedTypeName(typeConditionName: string | undefined, typeName: string): string {
  return typeConditionName ?? typeName;
}

function fieldReturnTypeName(
  schema: GraphQLSchema,
  typeName: string,
  fieldName: string,
): string | undefined {
  const type = schema.getType(typeName);
  if (!type) {
    return undefined;
  }
  if (isObjectType(type) || isInterfaceType(type)) {
    const field = type.getFields()[fieldName];
    if (field) {
      return getNamedType(field.type).name;
    }
  }
  if (isAbstractType(type) && (isInterfaceType(type) || isUnionType(type))) {
    for (const possible of schema.getPossibleTypes(type)) {
      const field = possible.getFields()[fieldName];
      if (field) {
        return getNamedType(field.type).name;
      }
    }
  }
  return undefined;
}

function selectionCoversSelection(
  have: SelectionSetNode | undefined,
  need: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  if (!have) {
    return false;
  }
  for (const sel of need.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      if (!selectionCoversField(have, sel, fragments, typeName, schema)) {
        return false;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const conditionName = sel.typeCondition?.name.value;
      if (!fragmentCanMatchType(conditionName, typeName, schema)) {
        continue;
      }
      if (
        !selectionCoversSelection(
          have,
          sel.selectionSet,
          fragments,
          narrowedTypeName(conditionName, typeName),
          schema,
        )
      ) {
        return false;
      }
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[sel.name.value];
      if (!fragment) {
        return false;
      }
      const conditionName = fragment.typeCondition.name.value;
      if (!fragmentCanMatchType(conditionName, typeName, schema)) {
        continue;
      }
      if (
        !selectionCoversSelection(
          have,
          fragment.selectionSet,
          fragments,
          narrowedTypeName(conditionName, typeName),
          schema,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function selectionCoversField(
  selectionSet: SelectionSetNode,
  field: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.name.value === field.name.value) {
      if (!field.selectionSet) {
        return true;
      }
      const nestedTypeName = fieldReturnTypeName(schema, typeName, field.name.value) ?? typeName;
      if (
        sel.selectionSet &&
        selectionCoversSelection(
          sel.selectionSet,
          field.selectionSet,
          fragments,
          nestedTypeName,
          schema,
        )
      ) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const conditionName = sel.typeCondition?.name.value;
      if (!fragmentAppliesToType(conditionName, typeName, schema)) {
        continue;
      }
      if (
        selectionCoversField(
          sel.selectionSet,
          field,
          fragments,
          narrowedTypeName(conditionName, typeName),
          schema,
        )
      ) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[sel.name.value];
      if (!fragment) {
        continue;
      }
      const conditionName = fragment.typeCondition.name.value;
      if (!fragmentAppliesToType(conditionName, typeName, schema)) {
        continue;
      }
      if (
        selectionCoversField(
          fragment.selectionSet,
          field,
          fragments,
          narrowedTypeName(conditionName, typeName),
          schema,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function fieldResponseKey(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

function rootFetchForPath(
  path: PathSegment[],
  dependsOn: readonly string[],
  byId: Map<string, PrefetchDepNode>,
): Extract<PlanDraftNode, { kind: 'Fetch' }> | undefined {
  const rootName = path[0];
  if (typeof rootName !== 'string') {
    return undefined;
  }
  for (const depId of dependsOn) {
    const src = byId.get(depId);
    if (src?.kind !== 'Fetch' || !src.rootField) {
      continue;
    }
    const fields = src.rootFields?.length ? src.rootFields : [src.rootField];
    if (fields.some(field => fieldResponseKey(field) === rootName)) {
      return src;
    }
  }
  return undefined;
}

function rootFieldSelectionForPath(
  producer: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  path: PathSegment[],
): SelectionSetNode | undefined {
  const rootName = path[0];
  if (typeof rootName !== 'string') {
    return undefined;
  }
  const fields = producer.rootFields?.length
    ? producer.rootFields
    : producer.rootField
      ? [producer.rootField]
      : [];
  const match = fields.find(field => fieldResponseKey(field) === rootName);
  return match?.selectionSet;
}

function nodeCoversRequiresField(
  node: PrefetchDepNode,
  field: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  typeName: string,
  schema: GraphQLSchema,
  rootPaths: PathSegment[][],
): boolean {
  if (node.kind === 'Fetch') {
    if (node.rootField) {
      let matched = false;
      for (const path of rootPaths) {
        const selection = rootFieldSelectionForPath(node, path);
        if (!selection) {
          continue;
        }
        matched = true;
        if (!selectionCoversField(selection, field, fragments, typeName, schema)) {
          return false;
        }
      }
      return matched;
    }
    return selectionCoversField(node.selectionSet, field, fragments, typeName, schema);
  }
  if (node.kind === 'BatchFetch') {
    return node.aliases.some(alias =>
      selectionCoversField(alias.selectionSet, field, fragments, typeName, schema),
    );
  }
  return false;
}

/**
 * True when every prefetch root path already has the `@requires` inputs on the
 * root producer. Nested paths still wait on the full `dependsOn`.
 */
function rootProducersSupplyRequires(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  rootPaths: PathSegment[][],
  requiredDeps: FieldNode[],
  byId: Map<string, PrefetchDepNode>,
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
): boolean {
  if (!requiredDeps.length) {
    return true;
  }
  const dependsOn = node.dependsOn;
  const entityTypeName = node.entityTypeName;
  if (dependsOn == null || !entityTypeName) {
    return false;
  }
  for (const path of rootPaths) {
    const producer = rootFetchForPath(path, dependsOn, byId);
    if (!producer) {
      return false;
    }
    const producerSelection = rootFieldSelectionForPath(producer, path);
    if (!producerSelection) {
      return false;
    }
    for (const dep of requiredDeps) {
      if (!selectionCoversField(producerSelection, dep, fragments, entityTypeName, schema)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Mark leaf-only entity Fetches that mix root-depth and nested flatten paths
 * so syncTopo can start their HTTP after root producers only. Nested parents
 * still wait on the full dependsOn; the early HTTP seeds entity reuse so the
 * real node can copy without a second upstream round-trip.
 *
 * Prefetch also waits for `@requires` inputs that the root producer did not
 * already return. Starting before those fields exist sends representations
 * without them and the requiring resolver sees `undefined`.
 *
 * Node count is unchanged (prefetch is not a scheduled node).
 */
export function annotateEntityPrefetch(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const nodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
  > = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, (typeof nodes)[number]>();
  for (const h of nodes) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }

  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (
      (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') &&
      node.continue
    ) {
      return { ...node, continue: rewrite(node.continue) };
    }
    if (node.kind !== 'Fetch' || !node.entityTypeName || !node.flattenPaths?.length) {
      return node;
    }
    if (node.rootField || node.contextArguments?.length || node.resolveToWrite) {
      return node;
    }
    if (!selectionIsLeafOnly(node.selectionSet)) {
      return node;
    }
    const rootPaths = node.flattenPaths.filter(p => p.length === 1);
    const nestedPaths = node.flattenPaths.filter(p => p.length > 1);
    if (!rootPaths.length || !nestedPaths.length) {
      return node;
    }
    const prefetchDeps: string[] = [];
    const keyFields = entityKeyFieldNames(node, planCtx);
    const laterSelects = collectTopLevelFieldNames(node.selectionSet);
    const missingKeys = new Set<string>();
    for (const key of keyFields) {
      if (!laterSelects.has(key)) {
        missingKeys.add(key);
      }
    }
    const requiredDeps = collectRequiresDeps(planCtx.stitchingInfo, node, planCtx);
    const missingRequires = new Set<string>();
    if (
      requiredDeps.length &&
      !rootProducersSupplyRequires(
        node,
        rootPaths,
        requiredDeps,
        byId,
        planCtx.fragments,
        planCtx.schema,
      )
    ) {
      for (const dep of requiredDeps) {
        if (dep.name.value !== '__typename') {
          missingRequires.add(dep.name.value);
        }
      }
    }
    const nodeDependsOn = node.dependsOn;
    if (nodeDependsOn == null) {
      return node;
    }
    for (const depId of nodeDependsOn) {
      const src = byId.get(depId);
      if (src?.kind === 'Fetch' && src.rootField) {
        const fields = src.rootFields?.length ? src.rootFields : [src.rootField];
        if (fields.some(field => rootPaths.some(p => p[0] === field.name.value))) {
          prefetchDeps.push(depId);
          continue;
        }
      }
      // Wait for nodes that supply an entity key this Fetch does not select
      // itself. Prefetch HTTP before that key exists fails satisfiability.
      if (src && nodeSelectsAny(src, missingKeys)) {
        prefetchDeps.push(depId);
        continue;
      }
      // Wait for nodes that supply a `@requires` input the root producer did
      // not already return. Prefetch before that input exists yields wrong values.
      if (src && nodeSelectsAny(src, missingRequires)) {
        prefetchDeps.push(depId);
      }
    }
    if (requiredDeps.length && missingRequires.size) {
      for (const dep of requiredDeps) {
        if (dep.name.value === '__typename') {
          continue;
        }
        let supplied = false;
        for (const depId of prefetchDeps) {
          const src = byId.get(depId);
          if (
            src &&
            node.entityTypeName &&
            nodeCoversRequiresField(
              src,
              dep,
              planCtx.fragments,
              node.entityTypeName,
              planCtx.schema,
              rootPaths,
            )
          ) {
            supplied = true;
            break;
          }
        }
        if (!supplied) {
          return node;
        }
      }
    }
    if (!prefetchDeps.length) {
      return node;
    }
    const fullDeps = node.dependsOn;
    if (fullDeps == null || prefetchDeps.length >= fullDeps.length) {
      return node;
    }
    return {
      ...node,
      prefetchDependsOn: prefetchDeps,
      prefetchFlattenPaths: rootPaths,
    };
  };

  return rewrite(root);
}
