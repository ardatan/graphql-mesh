import { versionInfo } from 'graphql';

function emptySources(): Record<string, unknown> {
  return Object.create(null);
}

/**
 * GraphQL 17 `getArgumentValues` expects `{ coerced, sources }`; GraphQL 16 accepts a flat map.
 * Local copy so overlaid stitch works against older `@graphql-tools/utils` (Gateway memtest).
 * Returns `any` to stay assignable to GraphQL 16/17 `VariableValues` across dual CI.
 */
export function asGetArgumentValuesVariables(variableValues: any): any {
  if (variableValues == null) {
    return undefined;
  }
  if (versionInfo.major >= 17 && !('coerced' in variableValues)) {
    return {
      coerced: variableValues,
      sources: emptySources(),
    };
  }
  return variableValues;
}

/**
 * Explicit conversion of a known flat coerced variable map: GraphQL 17 wants
 * the `{ coerced, sources }` envelope (`info.variableValues`,
 * `getArgumentValues`), GraphQL 16 the flat map. Unlike
 * {@link asGetArgumentValuesVariables} it never guesses from the keys, so a
 * variable named `coerced` stays a plain variable. `major` is injectable for
 * tests.
 */
export function flatVariableValuesToGraphQL(
  flatCoercedValues: Record<string, any>,
  major: number = versionInfo.major,
): any {
  if (major >= 17) {
    return {
      coerced: flatCoercedValues,
      sources: emptySources(),
    };
  }
  return flatCoercedValues;
}
