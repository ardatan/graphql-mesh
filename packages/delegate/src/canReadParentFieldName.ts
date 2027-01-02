import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  responsePathAsArray,
  type FieldNode,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { collectFields, collectSubFields, getDefinedRootType } from '@graphql-tools/utils';
import { getVariableValues } from './getCoercedVariableValues.js';
import { fieldArgumentsEqual } from './prepareGatewayDocument.js';

type FieldMap = Map<string, Array<FieldNode>>;
type Patch = { fields: FieldMap; patches?: Patch[] };

/**
 * True when a missing response key may be read from `parent[info.fieldName]`.
 *
 * Delegated payloads are keyed by client response keys. A sibling such as
 * `title: kind` stores `kind` under `title`. A deferred `x: title` must not
 * treat that value as `Book.title`. The same holds for the same field with
 * other arguments, as in `label(n: 1)` beside a deferred `other: label(n: 2)`.
 * Plain resolver data keyed by field name is still readable when no sibling
 * claimed `info.fieldName` for a different field or for other arguments.
 */
export function canReadParentFieldName(
  parent: { __typename?: unknown } | null | undefined,
  info: GraphQLResolveInfo,
): boolean {
  const fieldNode = info.fieldNodes[0];
  const responseKey = fieldNode?.alias?.value ?? info.fieldName;
  if (responseKey === info.fieldName) {
    return true;
  }
  // Partial resolve info, such as a direct defaultMergedResolver call, cannot
  // name the sibling selections. Keep the field-name fallback in that case.
  if (info.schema == null || info.operation == null) {
    return true;
  }
  const branches = collectParentFields(parent, info);
  if (branches == null || branches.length === 0) {
    return true;
  }
  const collected = pickBranch(branches, fieldNode);
  const current =
    (collected.fields.get(responseKey) ?? findPatchedField(collected.patches, responseKey))?.[0] ??
    fieldNode;
  return !claimedByOtherSelection(collected, info.fieldName, current);
}

function collectParentFields(
  parent: { __typename?: unknown } | null | undefined,
  info: GraphQLResolveInfo,
): Array<{ fields: FieldMap; patches: Patch[] }> | null {
  const path = info.path == null ? [] : responsePathAsArray(info.path);
  path.pop();
  const variableValues = getVariableValues(info.variableValues ?? {});
  const fragments = info.fragments ?? {};
  const rootType = getDefinedRootType(info.schema, info.operation.operation);
  if (rootType == null) {
    return null;
  }

  if (path.length === 0) {
    return [
      collectFields(info.schema, fragments, variableValues, rootType, info.operation.selectionSet),
    ];
  }

  const collected = collectFields(
    info.schema,
    fragments,
    variableValues,
    rootType,
    info.operation.selectionSet,
  );
  return walkParentFields(info, parent, path, rootType, collected, 0, fragments, variableValues);
}

function walkParentFields(
  info: GraphQLResolveInfo,
  parent: { __typename?: unknown } | null | undefined,
  path: Array<string | number>,
  objectType: GraphQLObjectType,
  collected: { fields: FieldMap; patches: Patch[] },
  index: number,
  fragments: GraphQLResolveInfo['fragments'],
  variableValues: ReturnType<typeof getVariableValues>,
): Array<{ fields: FieldMap; patches: Patch[] }> | null {
  while (index < path.length && typeof path[index] === 'number') {
    index++;
  }
  if (index >= path.length) {
    return [collected];
  }
  const segment = path[index]!;
  const nodes =
    collected.fields.get(String(segment)) ?? findPatchedField(collected.patches, String(segment));
  if (nodes == null || nodes.length === 0) {
    return null;
  }
  const nextTypes = nextObjectTypes(info, objectType, nodes[0]!.name.value, parent, path, segment);
  if (nextTypes.length === 0) {
    return null;
  }
  const branches: Array<{ fields: FieldMap; patches: Patch[] }> = [];
  for (const nextType of nextTypes) {
    const nextCollected = collectSubFields(info.schema, fragments, variableValues, nextType, nodes);
    const walked = walkParentFields(
      info,
      parent,
      path,
      nextType,
      nextCollected,
      index + 1,
      fragments,
      variableValues,
    );
    if (walked != null) {
      branches.push(...walked);
    }
  }
  return branches.length === 0 ? null : branches;
}

function pickBranch(
  branches: Array<{ fields: FieldMap; patches: Patch[] }>,
  fieldNode: FieldNode | undefined,
): { fields: FieldMap; patches: Patch[] } {
  if (fieldNode != null) {
    const matched = branches.filter(branch => branchContainsNode(branch, fieldNode));
    if (matched.length === 1) {
      return matched[0]!;
    }
    if (matched.length > 1) {
      return matched.reduce((merged, branch) => mergeCollected(merged, branch));
    }
  }
  return branches.reduce((merged, branch) => mergeCollected(merged, branch));
}

function branchContainsNode(patch: Patch, fieldNode: FieldNode): boolean {
  for (const nodes of patch.fields.values()) {
    if (nodes.includes(fieldNode)) {
      return true;
    }
  }
  return patch.patches.some(nested => branchContainsNode(nested, fieldNode));
}

function nextObjectTypes(
  info: GraphQLResolveInfo,
  parentType: GraphQLObjectType,
  fieldName: string,
  parent: { __typename?: unknown } | null | undefined,
  path: Array<string | number>,
  segment: string | number,
): GraphQLObjectType[] {
  const field = parentType.getFields()[fieldName];
  if (field == null) {
    return [];
  }
  const named = namedOutputType(field.type);
  if (isObjectType(named)) {
    return [named];
  }
  if (!isAbstractType(named)) {
    return [];
  }
  // The immediate parent is the last non-numeric path segment. A list index
  // can follow it, so the runtime type of that parent is usable there.
  if (isImmediateParent(path, segment)) {
    if (isObjectType(info.parentType)) {
      return [info.parentType];
    }
    if (typeof parent?.__typename === 'string') {
      const runtimeType = info.schema.getType(parent.__typename);
      if (isObjectType(runtimeType)) {
        return [runtimeType];
      }
    }
  }
  if (isInterfaceType(named)) {
    return [...info.schema.getImplementations(named).objects];
  }
  if (isUnionType(named)) {
    return [...named.getTypes()];
  }
  return [];
}

function isImmediateParent(path: Array<string | number>, segment: string | number): boolean {
  for (let index = path.length - 1; index >= 0; index--) {
    if (typeof path[index] !== 'number') {
      return path[index] === segment;
    }
  }
  return false;
}

function mergeCollected(
  left: { fields: FieldMap; patches: Patch[] } | null,
  right: { fields: FieldMap; patches: Patch[] },
): { fields: FieldMap; patches: Patch[] } {
  if (left == null) {
    return right;
  }
  const fields: FieldMap = new Map(left.fields);
  for (const [key, nodes] of right.fields) {
    const existing = fields.get(key);
    fields.set(key, existing == null ? nodes : existing.concat(nodes));
  }
  return { fields, patches: left.patches.concat(right.patches) };
}

function namedOutputType(type: GraphQLOutputType) {
  let current: GraphQLOutputType = type;
  while (isListType(current) || isNonNullType(current)) {
    current = current.ofType;
  }
  return getNamedType(current);
}

function findPatchedField(patches: Patch[], responseKey: string): FieldNode[] | null {
  for (const patch of patches) {
    const nodes = patch.fields.get(responseKey);
    if (nodes?.length) {
      return nodes;
    }
    if (patch.patches) {
      const nested = findPatchedField(patch.patches, responseKey);
      if (nested != null) {
        return nested;
      }
    }
  }
  return null;
}

function claimedByOtherSelection(patch: Patch, fieldName: string, current: FieldNode): boolean {
  const nodes = patch.fields.get(fieldName);
  if (nodes?.some(node => node.name.value !== fieldName || !fieldArgumentsEqual(node, current))) {
    return true;
  }
  return (
    patch.patches?.some(nested => claimedByOtherSelection(nested, fieldName, current)) ?? false
  );
}
