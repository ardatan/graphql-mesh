import { SPECS_ORIGIN } from './site-url.mjs';

/**
 * Canonical directive spec links:
 * - Mesh directives link directly to their section on https://specs.graphql-mesh.dev/<family>/v0.1#@<directive>
 * - External Federation / Connectors directives link to their canonical upstream specification.
 */
export const DIRECTIVES = {
  connect: {
    label: '@connect',
    href: 'https://specs.apollo.dev/connect/v0.4',
    description: 'HTTP/REST Connectors mapping (source, http, selection, entity).',
  },
  source: {
    label: '@source',
    href: 'https://specs.apollo.dev/connect/v0.4',
    description: 'Named HTTP source for @connect (HTTP/REST Connectors).',
  },
  meshSource: {
    label: '@source',
    href: `${SPECS_ORIGIN}/core/v0.1#@source`,
    description: 'Mesh core subgraph source attribution directive.',
  },
  merge: {
    label: '@merge',
    href: `${SPECS_ORIGIN}/core/v0.1#@merge`,
    description:
      'Type Merging list/batch entity hop (keyField / keyArg); prefer Federation @lookup for one-object entry fields.',
  },
  lookup: {
    label: '@lookup',
    href: 'https://graphql.github.io/graphql-federation-spec/draft',
    description:
      'Federation Spec entity recall on a Query field (import from graphql-federation-spec/draft).',
  },
  is: {
    label: '@is',
    href: 'https://graphql.github.io/graphql-federation-spec/draft',
    description: 'Federation Spec: map a @lookup argument onto an entity field selection.',
  },
  internal: {
    label: '@internal',
    href: 'https://graphql.github.io/graphql-federation-spec/draft',
    description: 'Federation Spec: hide a lookup field or type from the client-facing schema.',
  },
  transport: {
    label: '@transport',
    href: `${SPECS_ORIGIN}/core/v0.1#@transport`,
    description: 'Schema stamp: which Mesh transport Hive Gateway loads.',
  },
  hoist: {
    label: '@hoist',
    href: `${SPECS_ORIGIN}/core/v0.1#@hoist`,
    description: 'Hoist a nested field path onto a parent type.',
  },
  sql__query: {
    label: '@sql',
    href: `${SPECS_ORIGIN}/sql/v0.1#@sql`,
    description:
      'SQL SELECT mapping via @sql(kind: ROW|ROWS|...) (table, where, selection, entity).',
  },
  sql__mutation: {
    label: '@sql',
    href: `${SPECS_ORIGIN}/sql/v0.1#@sql`,
    description: 'SQL INSERT / UPDATE / DELETE via @sql(kind: INSERT|UPDATE|DELETE).',
  },
  sql__relation: {
    label: '@sql',
    href: `${SPECS_ORIGIN}/sql/v0.1#@sql`,
    description: 'SQL FK / join navigation via @sql on object fields.',
  },
  sql: {
    label: '@sql',
    href: `${SPECS_ORIGIN}/sql/v0.1#@sql`,
    description: 'SQL protocol directive (kind discriminator for query / mutation / relation).',
  },
  mongo: {
    label: '@mongo__*',
    href: `${SPECS_ORIGIN}/mongo/v0.1`,
    description: 'MongoDB op directives (@mongo__findOne, ...) with query / selection binders.',
  },
  protobuf__rpc: {
    label: '@protobuf__rpc',
    href: `${SPECS_ORIGIN}/protobuf/v0.1#@protobuf__rpc`,
    description: 'gRPC / Protobuf RPC mapping (service, method, args, selection).',
  },
  thrift__rpc: {
    label: '@thrift__rpc',
    href: `${SPECS_ORIGIN}/thrift/v0.1#@thrift__rpc`,
    description: 'Thrift binary RPC mapping (args, selection, throws).',
  },
  node: {
    label: '@node',
    href: `${SPECS_ORIGIN}/neo4j/v0.1#@node`,
    description: 'Neo4j graph node mapping directive.',
  },
  relationship: {
    label: '@relationship',
    href: `${SPECS_ORIGIN}/neo4j/v0.1#@relationship`,
    description: 'Neo4j graph relationship edge directive.',
  },
  key: {
    label: '@key',
    href: 'https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/directives',
    description: 'Federation entity key (often resolvable: false on join stubs).',
  },
  composeDirective: {
    label: '@composeDirective',
    href: 'https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/directives',
    description:
      'Non-core imported directives that survive composition (always pair with a matching directive definition).',
  },
  link: {
    label: '@link',
    href: 'https://specs.apollo.dev/link/v1.0',
    description: 'Import directive definitions from a spec URL.',
  },
  resolveTo: {
    label: '@resolveTo',
    href: `${SPECS_ORIGIN}/core/v0.1#@resolveTo`,
    description:
      'Additional resolvers / field delegation (sourceName, sourceFieldName, ...); prefer @key + HTTP/REST Connect or protocol entity maps for new work.',
  },
  pubsubOperation: {
    label: '@pubsubOperation',
    href: `${SPECS_ORIGIN}/pubsub/v0.1#@pubsubOperation`,
    description: 'Subscribe a field to a pubsub topic (EDFS / webhooks on Hive Gateway).',
  },
  pubsubPublish: {
    label: '@pubsubPublish',
    href: `${SPECS_ORIGIN}/pubsub/v0.1#@pubsubPublish`,
    description: 'Publish a field result to a pubsub topic after it resolves.',
  },
  skipAuth: {
    label: '@skipAuth',
    href: `${SPECS_ORIGIN}/auth/v0.1#@skipAuth`,
    description: 'Opt out of complete-protection auth on Hive Gateway.',
  },
  rateLimit: {
    label: '@rateLimit',
    href: `${SPECS_ORIGIN}/rate-limit/v0.1#@rateLimit`,
    description: 'Field-level rate limit hint enforced by Hive Gateway.',
  },
  authenticated: {
    label: '@authenticated',
    href: 'https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/directives',
    description: 'Federation auth: require an authenticated viewer.',
  },
};

export const PROTOCOLS = {
  'http-rest': {
    label: 'HTTP / REST',
    href: 'https://specs.apollo.dev/connect/v0.4',
    description:
      'HTTP/REST Connectors protocol: OpenAPI, JSON Schema, OData, SOAP-as-Connect (@connect / @source).',
  },
  sql: {
    label: 'SQL',
    href: `${SPECS_ORIGIN}/sql/v0.1`,
    description: 'Mesh SQL protocol: @sql kinds (ROW / ROWS / CRUD), transport-sql (Hive Gateway).',
  },
  mongo: {
    label: 'Mongo',
    href: `${SPECS_ORIGIN}/mongo/v0.1`,
    description: 'Mesh Mongo protocol: @mongo__* ops, transport-mongo (Hive Gateway).',
  },
  neo4j: {
    label: 'Neo4j',
    href: `${SPECS_ORIGIN}/neo4j/v0.1`,
    description:
      'Neo4j protocol: native @neo4j/graphql @node / @relationship; Mesh stamps transport-neo4j.',
  },
  thrift: {
    label: 'Thrift',
    href: `${SPECS_ORIGIN}/thrift/v0.1`,
    description:
      'Thrift protocol: binary @thrift__rpc or TJSON @connect from the same .thrift IDL.',
  },
  protobuf: {
    label: 'Protobuf / gRPC',
    href: `${SPECS_ORIGIN}/protobuf/v0.1`,
    description: 'Protobuf / gRPC protocol: @protobuf__rpc field-number maps, transport-protobuf.',
  },
  graphql: {
    label: 'GraphQL HTTP',
    href: `${SPECS_ORIGIN}/core/v0.1#@transport`,
    description:
      'GraphQL HTTP / Federation subgraphs: loadGraphQLHTTPSubgraph, transport kind http.',
  },
};

export const CONCEPTS = {
  mesh: {
    label: 'Mesh',
    href: '/v2',
    description: 'Federation framework: sources or SDL to subgraphs, composition, transports.',
  },
  loaders: {
    label: 'Loaders',
    href: '/v2/examples/music-store#stage-1-generate-the-chinook-catalog',
    description: 'Omnigraph packages that emit subgraph SDL from upstreams (not runtime fetch).',
  },
  transports: {
    label: 'Transports',
    href: `${SPECS_ORIGIN}/core/v0.1#@transport`,
    description: 'Gateway runtime packages that execute Mesh / Connect directives upstream.',
  },
  connectors: {
    label: 'HTTP/REST Connectors',
    href: 'https://specs.apollo.dev/connect/v0.4',
    description: 'HTTP/REST Connectors: @connect / @source mapping (not Mesh-only protocols).',
  },
  federation: {
    label: 'Federation',
    href: '/v2#enhance-an-existing-federation',
    description: 'Standardized type merging: entities/@key plus a federation gateway runtime.',
  },
  stitching: {
    label: 'Schema Stitching',
    href: '/v2/guides/migration',
    description:
      'Programmatic type-merging runtime (stitchSchemas); can run Federation. Not Schema Stitching Directives.',
  },
  gateway: {
    label: 'Gateway',
    href: '/v2#serve-subgraph',
    description: 'Runtime that executes the graph (federation gateway peers in Mesh v2).',
  },
  composition: {
    label: 'Composition',
    href: '/v2/examples/music-store#composition-all-three-then-serve',
    description: 'Combining subgraph SDL into a supergraph (Mesh Compose, Hive, Rover, ...).',
  },
  'schema-registry': {
    label: 'Schema registry',
    href: '/v2#enhance-an-existing-federation',
    description: 'Stores and distributes subgraph / supergraph SDL.',
  },
};

export const API_TERMS = {
  'hive-gateway': {
    label: 'Hive Gateway',
    href: 'https://the-guild.dev/graphql/hive/docs/gateway',
    description: 'Preferred Mesh runtime (JavaScript / TypeScript gateway).',
  },
  'apollo-router': {
    label: 'Apollo Router',
    href: 'https://www.apollographql.com/docs/graphos/routing',
    description: 'Peer runtime for Connect-compatible Mesh supergraphs.',
  },
  compose: {
    label: 'Mesh Compose',
    href: '/v2/examples/music-store#composition-all-three-then-serve',
    description: 'Composition via Mesh Compose: loaders and hand-written SDL to supergraph.',
  },
  'reading-sdl': {
    label: 'Reading generated SDL',
    href: '/v2/examples/music-store#stage-1-generate-the-chinook-catalog',
    description: 'How to recognize transports, Connect, keys, and selection on emitted SDL.',
  },
};
