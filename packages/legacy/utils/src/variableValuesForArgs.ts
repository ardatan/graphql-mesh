import { versionInfo } from 'graphql';

/**
 * Shape a successful {@link coerceGetVariableValuesResult} value for
 * `getArgumentValues` / `asGetArgumentValuesVariables`.
 *
 * GraphQL 17 needs the `{ coerced, sources }` envelope (custom scalars use
 * `sources`). GraphQL 16 must stay a flat coerced map — the tools
 * `asGetArgumentValuesVariables` helper does not unwrap an envelope, and
 * passing one makes required args look unset.
 */
export function variableValuesForGetArgumentValues(normalized: {
  variableValues: { coerced: Record<string, any>; sources?: Record<string, unknown> };
}): any {
  return versionInfo.major >= 17 ? normalized.variableValues : normalized.variableValues.coerced;
}
