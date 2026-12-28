import type { FieldNode, SelectionSetNode } from 'graphql';
import { isLocalField } from '../../localFields.js';
import { ensureTypename, selectionSetOf } from './setBasics.js';

/** A field and the narrowest type it is selected on. */
export type TypedField = { field: FieldNode; typeName: string };

/**
 * What to ask a subschema for when the client selects only gateway fields on an
 * object. The request must still say whether the object exists, because a missing
 * object is `null` and its gateway fields must not run.
 *
 * `__typename` is the smallest such selection: every composite type has it, also
 * types without a merge key, and no subschema resolver runs for it.
 *
 * Returns `undefined` when some field is not a gateway field. Then an empty
 * selection means that no subschema can provide that field.
 */
export function existenceSelectionForGatewayOnlyFields(
  localFields: Map<string, Set<string>> | undefined,
  fields: readonly TypedField[],
): SelectionSetNode | undefined {
  if (
    fields.length === 0 ||
    !fields.every(({ field, typeName }) => isLocalField(localFields, typeName, field.name.value))
  ) {
    return undefined;
  }
  // A client may use `__typename` as the alias of a gateway field.
  const responseKeys = new Set(fields.map(({ field }) => field.alias?.value ?? field.name.value));
  return ensureTypename(selectionSetOf([]), responseKeys);
}
