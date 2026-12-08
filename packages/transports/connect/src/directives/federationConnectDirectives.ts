import {
  DirectiveLocation,
  GraphQLBoolean,
  GraphQLDirective,
  GraphQLInputObjectType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLScalarType,
  GraphQLString,
  Kind,
  type ValueNode,
} from 'graphql';

/**
 * Shared Federation Connectors `@connect` / `@source` / `@link` directive defs.
 * Used by `@omnigraph/json-schema` (OpenAPI/REST) and `@omnigraph/odata` so subgraph
 * emit does not duplicate Apollo Connectors v0.4 shapes.
 *
 * Arg types match https://specs.apollo.dev/connect/v0.4 (`JSONSelection`,
 * `URLPathTemplate`). Composition strips these linked scalars / inputs from the
 * finalized supergraph — Apollo’s `@link(url: connect/v0.4)` owns them for Router.
 */

function parseStringLiteral(ast: ValueNode): string | null {
  return ast.kind === Kind.STRING || ast.kind === Kind.ENUM ? String((ast as any).value) : null;
}

/** Connectors mapping language (opaque string). */
export const JSONSelectionScalar = new GraphQLScalarType({
  name: 'JSONSelection',
  description: 'A custom syntax for mapping JSON data to GraphQL schema',
  serialize: String,
  parseValue: String,
  parseLiteral: parseStringLiteral,
});

/** HTTP path / URL template with optional `{$args…}` / `{$this…}` interpolations. */
export const URLPathTemplateScalar = new GraphQLScalarType({
  name: 'URLPathTemplate',
  description: 'A URL path with optional parameters, mapping to GraphQL fields or arguments',
  serialize: String,
  parseValue: String,
  parseLiteral: parseStringLiteral,
});

export const HTTPHeaderMappingInput = new GraphQLInputObjectType({
  name: 'HTTPHeaderMapping',
  fields: {
    name: { type: new GraphQLNonNull(GraphQLString) },
    value: { type: GraphQLString },
    from: { type: GraphQLString },
  },
});

export const ConnectHTTPInput = new GraphQLInputObjectType({
  name: 'ConnectHTTP',
  fields: {
    GET: { type: URLPathTemplateScalar },
    HEAD: { type: URLPathTemplateScalar },
    POST: { type: URLPathTemplateScalar },
    PUT: { type: URLPathTemplateScalar },
    PATCH: { type: URLPathTemplateScalar },
    DELETE: { type: URLPathTemplateScalar },
    headers: { type: new GraphQLList(new GraphQLNonNull(HTTPHeaderMappingInput)) },
    body: { type: JSONSelectionScalar },
    queryParams: { type: JSONSelectionScalar },
  },
});

export const SourceHTTPInput = new GraphQLInputObjectType({
  name: 'SourceHTTP',
  fields: {
    baseURL: { type: new GraphQLNonNull(GraphQLString) },
    headers: { type: new GraphQLList(new GraphQLNonNull(HTTPHeaderMappingInput)) },
    queryParams: { type: JSONSelectionScalar },
  },
});

export const ConnectorErrorsInput = new GraphQLInputObjectType({
  name: 'ConnectorErrors',
  fields: {
    message: { type: JSONSelectionScalar },
    extensions: { type: JSONSelectionScalar },
  },
});

/** Entity `$batch` chunk settings (`maxSize`). Kept with other `@connect` inputs. */
export const BatchSettingsInput = new GraphQLInputObjectType({
  name: 'BatchSettings',
  fields: {
    /** Max items per batch call; excess items become additional requests. */
    maxSize: { type: GraphQLInt },
  },
});

/** Mesh `@connect` field/object mapping - HTTP + JSONSelection. */
export const ConnectDirective = new GraphQLDirective({
  name: 'connect',
  // FIELD: Query/Mutation/Subscription resolvers. OBJECT: type-level entity fill.
  locations: [DirectiveLocation.FIELD_DEFINITION, DirectiveLocation.OBJECT],
  args: {
    /** `@source(name:)` this connect belongs to. */
    source: { type: GraphQLString },
    /** HTTP method/path/body/headers mapping. */
    http: { type: ConnectHTTPInput },
    /** JSONSelection projecting the response into GraphQL fields. */
    selection: { type: new GraphQLNonNull(JSONSelectionScalar) },
    /** Mark as entity resolver for Mesh `_entities`. */
    entity: { type: GraphQLBoolean },
    /** Error message/extensions selection. */
    errors: { type: ConnectorErrorsInput },
    /** Selection that must be truthy for a successful response. */
    isSuccess: { type: JSONSelectionScalar },
    /** Entity `$batch` chunk size (`maxSize`). */
    batch: { type: BatchSettingsInput },
  },
  isRepeatable: true,
});
/** Schema-level HTTP source (`baseURL` + default headers). */
export const SourceDirective = new GraphQLDirective({
  name: 'source',
  locations: [DirectiveLocation.SCHEMA],
  args: {
    /** Source name referenced by `@connect(source:)`. */
    name: { type: new GraphQLNonNull(GraphQLString) },
    /** HTTP base URL + default headers / queryParams. */
    http: { type: new GraphQLNonNull(SourceHTTPInput) },
    /** Default error mapping for this source. */
    errors: { type: ConnectorErrorsInput },
    /** Default success predicate for this source. */
    isSuccess: { type: JSONSelectionScalar },
  },
  isRepeatable: true,
});

/** Schema `@link` import for connect/federation specs. */
export const LinkDirective = new GraphQLDirective({
  name: 'link',
  locations: [DirectiveLocation.SCHEMA],
  args: {
    /** Spec URL. */
    url: { type: new GraphQLNonNull(GraphQLString) },
    /** Imported directive/type names. */
    import: { type: new GraphQLList(GraphQLString) },
  },
  isRepeatable: true,
});

export const CONNECT_LINK_URL = 'https://specs.apollo.dev/connect/v0.4';
export const FEDERATION_LINK_URL = 'https://specs.apollo.dev/federation/v2.14';
