import {
  getArgumentValues,
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  responsePathAsArray,
  versionInfo,
  type FieldNode,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { collectFields, collectSubFields, getDefinedRootType } from '@graphql-tools/utils';
import { getCoercedVariableValues, getVariableValues } from './getCoercedVariableValues.js';
import { fieldArgumentsEqual } from './prepareGatewayDocument.js';

type FieldMap = Map<string, Array<FieldNode>>;
type Patch = { fields: FieldMap; patches?: Patch[] };
type WalkResult = Array<{ fields: FieldMap; patches: Patch[] }> | null;

// One execution shares fragment and field-node identities. Equivalent ancestor
// walks reuse the same result instead of branching once per type sequence.
const walkCaches = new WeakMap<object, Map<string, WalkResult>>();
const nodeIds = new WeakMap<FieldNode, number>();
let nextNodeId = 1;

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
  return !claimedByOtherSelection(collected, info.fieldName, current, info);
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
  return walkParentFields(
    info,
    parent,
    path,
    rootType,
    collected,
    0,
    fragments,
    variableValues,
    walkCache(fragments),
    variableKey(variableValues),
  );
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
  cache: Map<string, WalkResult>,
  variables: string,
): WalkResult {
  while (index < path.length && typeof path[index] === 'number') {
    index++;
  }
  if (index >= path.length) {
    return [normalizeCollected(collected)];
  }
  const cacheKey = [
    objectType.name,
    index,
    pathSuffix(path, index),
    collectedKey(collected),
    info.parentType.name,
    typeof parent?.__typename === 'string' ? parent.__typename : '',
    variables,
  ].join('|');
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const segment = path[index]!;
  const nodes = collectResponseFieldNodes(collected, String(segment));
  if (nodes == null || nodes.length === 0) {
    cache.set(cacheKey, null);
    return null;
  }
  const nextTypes = nextObjectTypes(info, objectType, nodes[0]!.name.value, parent, path, index);
  if (nextTypes.length === 0) {
    cache.set(cacheKey, null);
    return null;
  }
  const branches: Array<{ fields: FieldMap; patches: Patch[] }> = [];
  const seen = new Set<string>();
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
      cache,
      variables,
    );
    if (walked == null) {
      continue;
    }
    for (const branch of walked) {
      // Identical selections stay one branch. A different implementation
      // selection, such as an inactive fragment's alias, stays separate.
      const branchKey = collectedKey(branch);
      if (seen.has(branchKey)) {
        continue;
      }
      seen.add(branchKey);
      branches.push(branch);
    }
  }
  const result = branches.length === 0 ? null : branches;
  cache.set(cacheKey, result);
  return result;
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
  return patch.patches?.some(nested => branchContainsNode(nested, fieldNode)) ?? false;
}

function nextObjectTypes(
  info: GraphQLResolveInfo,
  parentType: GraphQLObjectType,
  fieldName: string,
  parent: { __typename?: unknown } | null | undefined,
  path: Array<string | number>,
  index: number,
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
  if (isImmediateParent(path, index)) {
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

function walkCache(fragments: object): Map<string, WalkResult> {
  let cache = walkCaches.get(fragments);
  if (cache == null) {
    cache = new Map();
    walkCaches.set(fragments, cache);
  }
  return cache;
}

function variableKey(variableValues: ReturnType<typeof getVariableValues>): string {
  return JSON.stringify(variableValues);
}

function pathSuffix(path: Array<string | number>, index: number): string {
  const segments: string[] = [];
  for (let cursor = index; cursor < path.length; cursor++) {
    if (typeof path[cursor] !== 'number') {
      segments.push(String(path[cursor]));
    }
  }
  return segments.join('.');
}

function nodeId(node: FieldNode): number {
  let id = nodeIds.get(node);
  if (id == null) {
    id = nextNodeId++;
    nodeIds.set(node, id);
  }
  return id;
}

function collectedKey(collected: { fields: FieldMap; patches?: Patch[] }): string {
  const fields = [...collected.fields.entries()]
    .map(([key, nodes]) => `${key}=${nodes.map(nodeId).join(',')}`)
    .join('&');
  const patches = (collected.patches ?? []).map(patch => collectedKey(patch)).join(';');
  return `${fields}#${patches}`;
}

function normalizeCollected(collected: { fields: FieldMap; patches?: Patch[] }): {
  fields: FieldMap;
  patches: Patch[];
} {
  return { fields: collected.fields, patches: collected.patches ?? [] };
}

function isImmediateParent(path: Array<string | number>, index: number): boolean {
  for (let cursor = path.length - 1; cursor >= 0; cursor--) {
    if (typeof path[cursor] !== 'number') {
      return cursor === index;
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

function collectResponseFieldNodes(
  collected: { fields: FieldMap; patches?: Patch[] },
  responseKey: string,
): FieldNode[] | null {
  const nodes: FieldNode[] = [];
  const direct = collected.fields.get(responseKey);
  if (direct != null) {
    nodes.push(...direct);
  }
  collectPatchedFieldNodes(collected.patches, responseKey, nodes);
  return nodes.length === 0 ? null : nodes;
}

function collectPatchedFieldNodes(
  patches: Patch[] | undefined,
  responseKey: string,
  nodes: FieldNode[],
): void {
  if (patches == null) {
    return;
  }
  for (const patch of patches) {
    const found = patch.fields.get(responseKey);
    if (found != null) {
      nodes.push(...found);
    }
    collectPatchedFieldNodes(patch.patches, responseKey, nodes);
  }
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

function claimedByOtherSelection(
  patch: Patch,
  fieldName: string,
  current: FieldNode,
  info: GraphQLResolveInfo,
): boolean {
  const nodes = patch.fields.get(fieldName);
  if (
    nodes?.some(
      node => node.name.value !== fieldName || !fieldArgumentsMatch(node, current, fieldName, info),
    )
  ) {
    return true;
  }
  return (
    patch.patches?.some(nested => claimedByOtherSelection(nested, fieldName, current, info)) ??
    false
  );
}

function fieldArgumentsMatch(
  left: FieldNode,
  right: FieldNode,
  fieldName: string,
  info: GraphQLResolveInfo,
): boolean {
  if (fieldArgumentsEqual(left, right)) {
    return true;
  }
  const parentType = info.parentType;
  if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
    return false;
  }
  const field = parentType.getFields()[fieldName];
  if (field == null) {
    return false;
  }
  const leftValues = coerceFieldArguments(field, left, info);
  const rightValues = coerceFieldArguments(field, right, info);
  return leftValues != null && rightValues != null && argumentValuesEqual(leftValues, rightValues);
}

function coerceFieldArguments(
  field: GraphQLField<unknown, unknown>,
  node: FieldNode,
  info: GraphQLResolveInfo,
): Record<string, unknown> | null {
  try {
    // GraphQL 16 reads a flat variable map. GraphQL 17 reads `{ coerced, sources }`.
    const variableValues =
      versionInfo.major >= 17
        ? getVariableValues(info.variableValues ?? {})
        : (getCoercedVariableValues(info.variableValues) ?? {});
    return getArgumentValues(field, node, variableValues as never);
  } catch {
    return null;
  }
}

function argumentValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (left == null || right == null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => argumentValuesEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every(
    key =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      argumentValuesEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      ),
  );
}
