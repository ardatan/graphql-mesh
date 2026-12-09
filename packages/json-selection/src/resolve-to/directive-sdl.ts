/**
 * Shared Mesh `@resolveTo` directive SDL (core/v0.1), including companion
 * scalars. Used when typeDefs carry `@resolveTo` but the directive definition
 * was never composed into the schema.
 */
export const RESOLVE_TO_DIRECTIVE_SDL = /* GraphQL */ `
  scalar ResolveToSourceArgs
  scalar JSONSelection
  directive @resolveTo(
    requiredSelectionSet: String
    sourceName: String
    sourceTypeName: String
    sourceFieldName: String
    subgraph: String
    coordinate: String
    sourceSelectionSet: String
    sourceArgs: ResolveToSourceArgs
    args: ResolveToSourceArgs
    keyField: String
    keysArg: String
    valueKeyField: String
    pubsubTopic: String
    filterBy: String
    additionalArgs: ResolveToSourceArgs
    result: String
    resultSelection: JSONSelection
    resultType: String
  ) on FIELD_DEFINITION
`;
