import {
  getVariableValues,
  versionInfo,
  type GraphQLSchema,
  type VariableDefinitionNode,
} from 'graphql';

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
 * `info.variableValues` / `getArgumentValues` input for a subscription hop.
 * GraphQL 16: the flat coerced map. GraphQL 17: the `{ coerced, sources }`
 * envelope with the `sources` (signatures + supplied values) of a fresh
 * coercion of the wire variables, so variables nested in literals
 * (`filter: { topic: $topic }`) are substituted and operation defaults apply
 * when a variable is omitted. Values already coerced by the request win over
 * the fresh coercion. `major` is injectable for tests.
 */
export function variableValuesForSubscription(
  schema: GraphQLSchema,
  variableDefinitions: readonly VariableDefinitionNode[] | undefined,
  flatCoercedValues: Record<string, any>,
  wireValues: Record<string, any> | undefined,
  major: number = versionInfo.major,
): any {
  if (major < 17) {
    return flatCoercedValues;
  }
  let sources = emptySources();
  const coerced: Record<string, any> = {};
  if (variableDefinitions?.length) {
    const fresh = getVariableValues(schema, variableDefinitions, wireValues ?? flatCoercedValues, {
      maxErrors: 50,
    }) as { variableValues?: { coerced: Record<string, any>; sources: Record<string, unknown> } };
    if (fresh.variableValues != null) {
      sources = fresh.variableValues.sources;
      Object.assign(coerced, fresh.variableValues.coerced);
    }
  }
  for (const name of Object.keys(flatCoercedValues)) {
    if (flatCoercedValues[name] !== undefined) {
      coerced[name] = flatCoercedValues[name];
    }
  }
  return { coerced, sources };
}
