import {
  doTypesOverlap,
  isCompositeType,
  type FieldNode,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';

interface FieldUse {
  node: FieldNode;
  parentType: GraphQLNamedType | undefined;
}

/** Response name -> every field below the root that uses it. */
export type FieldUsesByKey = Map<string, FieldUse[]>;

export function addFieldUse(
  usesByKey: FieldUsesByKey,
  responseKey: string,
  node: FieldNode,
  parentType: GraphQLNamedType | undefined,
): void {
  const uses = usesByKey.get(responseKey);
  if (uses == null) {
    usesByKey.set(responseKey, [{ node, parentType }]);
  } else {
    uses.push({ node, parentType });
  }
}

/** True when both fields can be selected on the same object. */
function canShareObject(
  schema: GraphQLSchema,
  a: GraphQLNamedType | undefined,
  b: GraphQLNamedType | undefined,
): boolean {
  return !isCompositeType(a) || !isCompositeType(b) || doTypesOverlap(schema, a, b);
}

/**
 * Fields to rename because their response name also stands for another field of
 * the same object, as in `{ book { x: title } books { x: isbn } }`. Stitching shares
 * the values of an entity between its places by response name. One field keeps
 * the name, the plain one if there is one.
 *
 * Other arguments alone do not count: values of fields with arguments are never
 * shared between the places of an entity.
 */
export function fieldsToRename(
  schema: GraphQLSchema,
  responseKey: string,
  uses: readonly FieldUse[],
): FieldNode[] {
  const firstName = uses[0]!.node.name.value;
  if (uses.every(({ node }) => node.name.value === firstName)) {
    return [];
  }
  const keptName = uses.some(({ node }) => node.name.value === responseKey)
    ? responseKey
    : firstName;
  // The rename of a use depends only on its parent type and field name.
  const groups = new Map<string, FieldUse>();
  for (const use of uses) {
    const key = `${use.parentType?.name ?? ''}\0${use.node.name.value}`;
    if (!groups.has(key)) {
      groups.set(key, use);
    }
  }
  const renamedGroups = new Set<string>();
  for (const [key, use] of groups) {
    if (use.node.name.value === keptName) {
      continue;
    }
    for (const other of groups.values()) {
      if (
        other.node.name.value !== use.node.name.value &&
        canShareObject(schema, use.parentType, other.parentType)
      ) {
        renamedGroups.add(key);
        break;
      }
    }
  }
  return uses
    .filter(use => renamedGroups.has(`${use.parentType?.name ?? ''}\0${use.node.name.value}`))
    .map(({ node }) => node);
}
