import {
  buildASTSchema,
  Kind,
  parse,
  type DirectiveDefinitionNode,
  type DocumentNode,
  type GraphQLScalarType,
  type ObjectTypeDefinitionNode,
  type ScalarTypeDefinitionNode,
} from 'graphql';

/**
 * Shared Mesh `@transport` directive SDL (core/v0.1), including companion
 * scalar. Top-level args mirror Hive `TransportEntry` (`kind`, `subgraph`,
 * `location`, `headers`). Kind-specific fields belong in `options`.
 *
 * Parsed once at module load; prefer {@link TRANSPORT_DIRECTIVE_DEF} /
 * {@link TransportDirective} over re-parsing this string.
 */
export const TRANSPORT_DIRECTIVE_SDL = /* GraphQL */ `
  scalar TransportOptions
  directive @transport(
    subgraph: String!
    kind: String!
    location: String
    headers: [[String]]
    options: TransportOptions
  ) repeatable on SCHEMA
`;

/** Once-parsed {@link TRANSPORT_DIRECTIVE_SDL}. */
export const TRANSPORT_DIRECTIVE_DEF: DocumentNode = parse(TRANSPORT_DIRECTIVE_SDL, {
  noLocation: true,
});

export const transportOptionsScalarDefinitionNode = TRANSPORT_DIRECTIVE_DEF.definitions.find(
  (d): d is ScalarTypeDefinitionNode =>
    d.kind === Kind.SCALAR_TYPE_DEFINITION && d.name.value === 'TransportOptions',
)!;

export const transportDirectiveDefinitionNode = TRANSPORT_DIRECTIVE_DEF.definitions.find(
  (d): d is DirectiveDefinitionNode =>
    d.kind === Kind.DIRECTIVE_DEFINITION && d.name.value === 'transport',
)!;

/**
 * Same AST nodes as {@link TRANSPORT_DIRECTIVE_DEF} without the companion
 * scalar (when the host document already defines `TransportOptions`).
 */
export const TRANSPORT_DIRECTIVE_DEF_WITHOUT_OPTIONS_SCALAR: DocumentNode = {
  kind: Kind.DOCUMENT,
  definitions: [transportDirectiveDefinitionNode],
};

const bootstrapQueryType: ObjectTypeDefinitionNode = {
  kind: Kind.OBJECT_TYPE_DEFINITION,
  name: { kind: Kind.NAME, value: 'Query' },
  fields: [
    {
      kind: Kind.FIELD_DEFINITION,
      name: { kind: Kind.NAME, value: '_' },
      type: {
        kind: Kind.NAMED_TYPE,
        name: { kind: Kind.NAME, value: 'String' },
      },
    },
  ],
};

const transportBootstrapSchema = buildASTSchema(
  {
    kind: Kind.DOCUMENT,
    definitions: [...TRANSPORT_DIRECTIVE_DEF.definitions, bootstrapQueryType],
  },
  { assumeValid: true, assumeValidSDL: true },
);

/**
 * Kind-specific transport config bag (REST qs/timeout, gRPC ssl, Neo4j auth, …).
 * Matches Hive `TransportEntry.options`. Derived once from {@link TRANSPORT_DIRECTIVE_DEF}.
 */
export const TransportOptionsScalar = transportBootstrapSchema.getType(
  'TransportOptions',
) as GraphQLScalarType;

/**
 * Shared Mesh `@transport` GraphQLDirective derived once from
 * {@link TRANSPORT_DIRECTIVE_DEF}.
 */
export const TransportDirective = transportBootstrapSchema.getDirective('transport')!;

export type TransportDirectiveArgs<Options extends Record<string, unknown> = Record<string, any>> =
  {
    subgraph: string;
    kind: string;
    location?: string;
    headers?: [string, string][] | Record<string, string>;
    options?: Options;
  };

/** OData-only knobs nested under `@transport(options: { odata: … })`. */
export type ODataTransportOptions = {
  /** Coalesce sibling Connectors HTTP into `POST /$batch`. */
  batch?: 'none' | 'json' | 'multipart';
  /** Prefer parent `$expand` payloads over per-nav HTTP round-trips. */
  expandNavProps?: boolean;
  /**
   * Extra header names treated like credentials for `/$batch` partitioning and
   * outer-batch forward (e.g. `x-session`, gateway subscription keys).
   */
  securityHeaderNames?: string[];
};

/** Connector-transport `@transport(options:)` fields (HTTP qs/timeout, optional OData). */
export type ConnectTransportDirectiveOptions = {
  timeout?: number;
  queryParams?: Record<string, string>;
  queryStringOptions?: Record<string, any>;
  /**
   * Arbitrary map exposed as `$config` in Connect HTTP templates and JSON Selection
   * (use `$config.…`; bare `config.…` is a response-body path). Prefer runtime
   * `transportEntry.options.config` for secrets — `@transport(options: { config })`
   * literals are serialized into composed supergraph SDL.
   */
  config?: Record<string, any>;
  /** Present when the subgraph was loaded from OData. */
  odata?: ODataTransportOptions;
};

/** Read kind-specific options from `@transport(options:)`. */
export function getTransportOptions<Options extends Record<string, any> = Record<string, any>>(
  transport: Partial<TransportDirectiveArgs<Options>> | null | undefined,
): Options {
  return (transport?.options || {}) as Options;
}
