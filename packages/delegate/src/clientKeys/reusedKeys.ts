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
function canShareObject(schema: GraphQLSchema, a: FieldUse, b: FieldUse): boolean {
  return (
    !isCompositeType(a.parentType) ||
    !isCompositeType(b.parentType) ||
    doTypesOverlap(schema, a.parentType, b.parentType)
  );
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
  return uses
    .filter(
      use =>
        use.node.name.value !== keptName &&
        uses.some(
          other =>
            other.node.name.value !== use.node.name.value && canShareObject(schema, use, other),
        ),
    )
    .map(({ node }) => node);
}
