export type MeshDirectiveLocation =
  | 'SCHEMA'
  | 'OBJECT'
  | 'INTERFACE'
  | 'UNION'
  | 'ENUM'
  | 'ENUM_VALUE'
  | 'SCALAR'
  | 'INPUT_OBJECT'
  | 'FIELD_DEFINITION'
  | 'ARGUMENT_DEFINITION'
  | 'INPUT_FIELD_DEFINITION';

export type MeshSpecFamily = 'core' | 'pubsub' | 'sql' | 'thrift' | 'protobuf' | 'mongo' | 'neo4j';

export type MeshProtocolFamily = Exclude<MeshSpecFamily, 'core' | 'pubsub'>;

/** Built-in and recognized Mesh `@transport(kind:)` values. */
export const KNOWN_MESH_TRANSPORT_KINDS: ReadonlySet<string> = new Set([
  'connect',
  'grpc',
  'http',
  'http-callback',
  'mongo',
  'neo4j',
  'odata',
  'protobuf',
  'rest',
  'soap',
  'sql',
  'thrift',
  'ws',
]);

/** Directives that are always Mesh core (never Connectors `@source`). */
export const MESH_CORE_USAGE_NAMES: ReadonlySet<string> = new Set([
  'transport',
  'merge',
  'meshSource',
  'resolveTo',
  'hoist',
]);

/** Directives belonging to `https://specs.graphql-mesh.dev/pubsub/v0.1`. */
export const MESH_PUBSUB_USAGE_NAMES: ReadonlySet<string> = new Set([
  'pubsubOperation',
  'pubsubPublish',
]);

/** MongoDB operation directives belonging to `https://specs.graphql-mesh.dev/mongo/v0.1`. */
export const MESH_MONGO_DIRECTIVE_NAMES: ReadonlySet<string> = new Set([
  'mongo__findOne',
  'mongo__find',
  'mongo__count',
  'mongo__connection',
  'mongo__pagination',
  'mongo__aggregate',
  'mongo__insertOne',
  'mongo__insertMany',
  'mongo__updateOne',
  'mongo__updateMany',
  'mongo__deleteOne',
  'mongo__deleteMany',
]);

/** Neo4j graph model directives belonging to `https://specs.graphql-mesh.dev/neo4j/v0.1`. */
export const MESH_NEO4J_DIRECTIVE_NAMES: ReadonlySet<string> = new Set([
  'node',
  'relationship',
  'relationshipProperties',
  'alias',
  'cypher',
  'plural',
]);

/**
 * Unambiguous Mesh protocol directives mapped to their required spec family.
 * Neo4j directives are excluded here because names like `@node` and `@alias`
 * can be user-defined on non-Neo4j subgraphs; they are validated only when the
 * schema uses `@transport(kind: "neo4j")` or links `neo4j/v0.1`.
 */
export const MESH_PROTOCOL_DIRECTIVE_FAMILIES: ReadonlyMap<string, MeshProtocolFamily> = new Map([
  ['sql', 'sql'],
  ['thrift__rpc', 'thrift'],
  ['protobuf__rpc', 'protobuf'],
  ...[...MESH_MONGO_DIRECTIVE_NAMES].map(name => [name, 'mongo'] as const),
]);

/**
 * Directives with dedicated non-core Mesh spec families that must never be
 * imported from `core/v0.1` or a mismatched Mesh spec family URL.
 */
export const MESH_DEDICATED_FAMILY_DIRECTIVES: ReadonlyMap<string, string> = new Map([
  ['pubsubOperation', 'pubsub'],
  ['pubsubPublish', 'pubsub'],
  ['sql', 'sql'],
  ['thrift__rpc', 'thrift'],
  ['protobuf__rpc', 'protobuf'],
  ...[...MESH_MONGO_DIRECTIVE_NAMES].map(name => [name, 'mongo'] as const),
  ['skipAuth', 'auth'],
  ['rateLimit', 'rate-limit'],
  ['cacheControl', 'cache'],
]);

/**
 * Family directives that composition also imports under `core/v0.1` when a subgraph declares
 * them without a `@link`, so a core import of these names is not a wrong-family import.
 */
export const MESH_CORE_IMPORTABLE_DIRECTIVES: ReadonlySet<string> = new Set([
  'skipAuth',
  'rateLimit',
  'cacheControl',
]);

export const MESH_SQL_KINDS: ReadonlySet<string> = new Set([
  'ROW',
  'ROWS',
  'CONNECTION',
  'COUNT',
  'INSERT',
  'UPDATE',
  'DELETE',
]);

export const MESH_THRIFT_MESSAGE_TYPES: ReadonlySet<string> = new Set(['CALL', 'ONEWAY']);

export const MESH_NEO4J_RELATION_DIRECTIONS: ReadonlySet<string> = new Set(['IN', 'OUT']);

const MESH_SOURCE_LOCATIONS: ReadonlySet<MeshDirectiveLocation> = new Set([
  'SCALAR',
  'OBJECT',
  'FIELD_DEFINITION',
  'ARGUMENT_DEFINITION',
  'INTERFACE',
  'UNION',
  'ENUM',
  'ENUM_VALUE',
  'INPUT_OBJECT',
  'INPUT_FIELD_DEFINITION',
]);

const FIELD_ONLY: ReadonlySet<MeshDirectiveLocation> = new Set(['FIELD_DEFINITION']);
const FIELD_OR_OBJECT: ReadonlySet<MeshDirectiveLocation> = new Set(['FIELD_DEFINITION', 'OBJECT']);
const OBJECT_ONLY: ReadonlySet<MeshDirectiveLocation> = new Set(['OBJECT']);

/**
 * Allowed GraphQL locations for Mesh core, pubsub, and protocol directives.
 * Mirrors `specs/content/*\/v0.1.graphql` and loader directive definitions.
 */
export const MESH_DIRECTIVE_ALLOWED_LOCATIONS: ReadonlyMap<
  string,
  ReadonlySet<MeshDirectiveLocation>
> = new Map([
  ['transport', new Set<MeshDirectiveLocation>(['SCHEMA'])],
  ['hoist', FIELD_ONLY],
  ['resolveTo', FIELD_ONLY],
  ['merge', FIELD_ONLY],
  ['meshSource', MESH_SOURCE_LOCATIONS],
  ['source', MESH_SOURCE_LOCATIONS],
  ['pubsubOperation', FIELD_ONLY],
  ['pubsubPublish', FIELD_ONLY],
  ['sql', FIELD_OR_OBJECT],
  ['thrift__rpc', FIELD_ONLY],
  ['protobuf__rpc', FIELD_OR_OBJECT],
  ['mongo__findOne', FIELD_OR_OBJECT],
  ['mongo__find', FIELD_ONLY],
  ['mongo__count', FIELD_ONLY],
  ['mongo__connection', FIELD_ONLY],
  ['mongo__pagination', FIELD_ONLY],
  ['mongo__aggregate', FIELD_ONLY],
  ['mongo__insertOne', FIELD_ONLY],
  ['mongo__insertMany', FIELD_ONLY],
  ['mongo__updateOne', FIELD_ONLY],
  ['mongo__updateMany', FIELD_ONLY],
  ['mongo__deleteOne', FIELD_ONLY],
  ['mongo__deleteMany', FIELD_ONLY],
]);

/** Allowed locations for Neo4j directives (checked only on Neo4j subgraphs). */
export const MESH_NEO4J_ALLOWED_LOCATIONS: ReadonlyMap<
  string,
  ReadonlySet<MeshDirectiveLocation>
> = new Map([
  ['node', OBJECT_ONLY],
  ['relationshipProperties', OBJECT_ONLY],
  ['relationship', FIELD_ONLY],
  ['alias', FIELD_ONLY],
  ['cypher', FIELD_ONLY],
  ['plural', new Set<MeshDirectiveLocation>(['OBJECT', 'INTERFACE', 'UNION'])],
]);

/**
 * Mesh stitching `@source` has `subgraph:`; Connectors `@source` has `http:`. When the Mesh core
 * `@link` imports `@source` under its own name (`meshOwnsSource`), any non-Connectors shape is
 * treated as Mesh so malformed arguments are still validated.
 */
export function isMeshStitchingSourceArgs(value: unknown, meshOwnsSource = false): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.prototype.hasOwnProperty.call(value, 'subgraph')) return true;
  return meshOwnsSource && !Object.prototype.hasOwnProperty.call(value, 'http');
}
