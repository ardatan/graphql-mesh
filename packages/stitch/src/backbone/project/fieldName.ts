import { CLIENT_OWNED_TYPENAME_KEY } from '../execute/runtimeTypename.js';
import type { ProjectionCollectedField } from '../plan/projection/types.js';

/**
 * Whether a value missing under its stored name may be read by its schema field
 * name, which is how gateway resolvers return it. When the client selects a
 * field with other arguments than Mesh does for its own use, the subgraph value
 * under the field name is not the one the client asked for.
 */
export function canReadByFieldName(
  field: ProjectionCollectedField,
  value: object,
  fromSubgraph: boolean,
): boolean {
  if (!Object.hasOwn(value, field.fieldName)) {
    return false;
  }
  return (
    !fromSubgraph || field.sourceKey === field.responseKey || field.responseKey !== field.fieldName
  );
}

/**
 * `__typename: title` is stored under an internal name and gets its client name
 * here, so type resolution must be told not to read it as the runtime type.
 */
export function markClientOwnedTypename(
  fields: readonly ProjectionCollectedField[],
  projected: object,
): void {
  if (
    Object.hasOwn(projected, '__typename') &&
    fields.some(field => field.responseKey === '__typename' && field.fieldName !== '__typename')
  ) {
    Object.defineProperty(projected, CLIENT_OWNED_TYPENAME_KEY, {
      value: true,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
}
