import {
  getNamedType,
  isListType,
  isNonNullType,
  isObjectType,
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
  const collected = collectParentFields(parent, info);
  if (collected == null) {
    return true;
  }
  const current =
    (collected.fields.get(responseKey) ?? findPatchedField(collected.patches, responseKey))?.[0] ??
    fieldNode;
  return !claimedByOtherSelection(collected, info.fieldName, current);
}

function collectParentFields(
  parent: { __typename?: unknown } | null | undefined,
  info: GraphQLResolveInfo,
): { fields: FieldMap; patches: Patch[] } | null {
  const path = info.path == null ? [] : responsePathAsArray(info.path);
  path.pop();
  const variableValues = getVariableValues(info.variableValues ?? {});
  const fragments = info.fragments ?? {};
  const rootType = getDefinedRootType(info.schema, info.operation.operation);
  if (rootType == null) {
    return null;
  }

  if (path.length === 0) {
    return collectFields(
      info.schema,
      fragments,
      variableValues,
      rootType,
      info.operation.selectionSet,
    );
  }

  let objectType: GraphQLObjectType = rootType;
  let fieldNodes: FieldNode[] | null = null;
  let collected = collectFields(
    info.schema,
    fragments,
    variableValues,
    objectType,
    info.operation.selectionSet,
  );

  for (const segment of path) {
    if (typeof segment === 'number') {
      continue;
    }
    const nodes =
      collected.fields.get(String(segment)) ?? findPatchedField(collected.patches, String(segment));
    if (nodes == null || nodes.length === 0) {
      return null;
    }
    fieldNodes = nodes;
    const nextType = nextObjectType(
      info.schema,
      objectType,
      nodes[0]!.name.value,
      parent,
      path,
      segment,
    );
    if (nextType == null) {
      return null;
    }
    objectType = nextType;
    collected = collectSubFields(info.schema, fragments, variableValues, objectType, fieldNodes);
  }

  return collected;
}

function nextObjectType(
  schema: GraphQLSchema,
  parentType: GraphQLObjectType,
  fieldName: string,
  parent: { __typename?: unknown } | null | undefined,
  path: Array<string | number>,
  segment: string | number,
): GraphQLObjectType | null {
  const field = parentType.getFields()[fieldName];
  if (field == null) {
    return null;
  }
  const named = namedOutputType(field.type);
  if (isObjectType(named)) {
    return named;
  }
  // Last path segment is the immediate parent. Use the runtime type when known.
  if (path[path.length - 1] === segment && typeof parent?.__typename === 'string') {
    const runtimeType = schema.getType(parent.__typename);
    if (isObjectType(runtimeType)) {
      return runtimeType;
    }
  }
  return null;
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
