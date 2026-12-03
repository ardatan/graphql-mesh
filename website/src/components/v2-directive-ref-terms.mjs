/**
 * Term dictionary for GraphQL Mesh v2 hover reference links.
 * Imported by both `v2-directive-ref.tsx` and the automated dictionary check in
 * `website/scripts/generate-llm-docs.test.mjs`.
 */

export const DIRECTIVES = {
  connect: {
    label: '@connect',
    anchor: 'connect',
    description: 'HTTP/REST Connectors mapping (source, http, selection, entity).',
  },
  source: {
    label: '@source',
    anchor: 'connect',
    description: 'Named HTTP source for @connect (HTTP/REST Connectors).',
  },
  merge: {
    label: '@merge',
    anchor: 'merge',
    description:
      'Type Merging list/batch entity hop (keyField / keyArg); prefer Federation @lookup for one-object entry fields.',
  },
  lookup: {
    label: '@lookup',
    anchor: 'lookup',
    description:
      'Federation Spec entity recall on a Query field (import from graphql-federation-spec/draft).',
  },
  is: {
    label: '@is',
    anchor: 'lookup',
    description: 'Federation Spec: map a @lookup argument onto an entity field selection.',
  },
  internal: {
    label: '@internal',
    anchor: 'lookup',
    description: 'Federation Spec: hide a lookup field/type from the client-facing schema.',
  },
  transport: {
    label: '@transport',
    anchor: 'transport',
    description: 'Schema stamp: which Mesh transport Hive Gateway loads.',
  },
  sql__query: {
    label: '@sql',
    anchor: 'sql',
    description:
      'SQL SELECT mapping via @sql(kind: ROW|ROWS|...) (table, where, selection, entity).',
  },
  sql__mutation: {
    label: '@sql',
    anchor: 'sql',
    description: 'SQL INSERT / UPDATE / DELETE via @sql(kind: INSERT|UPDATE|DELETE).',
  },
  sql__relation: {
    label: '@sql',
    anchor: 'sql',
    description: 'SQL FK / join navigation via @sql on object fields.',
  },
  sql: {
    label: '@sql',
    anchor: 'sql',
    description: 'SQL protocol directive (kind discriminator for query / mutation / relation).',
  },
  mongo: {
    label: '@mongo__*',
    anchor: 'mongo',
    description: 'MongoDB op directives (@mongo__findOne, ...) with query / selection binders.',
  },
  protobuf__rpc: {
    label: '@protobuf__rpc',
    anchor: 'protobuf',
    description: 'gRPC / Protobuf RPC mapping (service, method, args, selection).',
  },
  thrift__rpc: {
    label: '@thrift__rpc',
    anchor: 'thrift',
    description: 'Thrift binary RPC mapping (args, selection, throws).',
  },
  key: {
    label: '@key',
    anchor: 'federation',
    description: 'Federation entity key (often resolvable: false on join stubs).',
  },
  shareable: {
    label: '@shareable',
    anchor: 'federation',
    description:
      'Federation directive allowing multiple subgraphs to resolve the same field on an object type.',
  },
  composeDirective: {
    label: '@composeDirective',
    anchor: 'federation',
    description:
      'Non-core imported directives that survive composition (always pair with a matching directive definition).',
  },
  link: {
    label: '@link',
    anchor: 'link',
    description: 'Import directive definitions from a spec URL.',
  },
  resolveTo: {
    label: '@resolveTo',
    anchor: 'resolveTo',
    description:
      'Additional resolvers / field delegation (sourceName, sourceFieldName, ...); prefer @key + HTTP/REST Connect or protocol entity maps for new work.',
  },
  pubsubOperation: {
    label: '@pubsubOperation',
    anchor: 'pubsub',
    description: 'Subscribe a field to a pubsub topic (EDFS / webhooks on Hive Gateway).',
  },
  pubsubPublish: {
    label: '@pubsubPublish',
    anchor: 'pubsub',
    description: 'Publish a field result to a pubsub topic after it resolves.',
  },
  skipAuth: {
    label: '@skipAuth',
    anchor: 'auth',
    description: 'Opt out of complete-protection auth on Hive Gateway.',
  },
  rateLimit: {
    label: '@rateLimit',
    anchor: 'rateLimit',
    description: 'Field-level rate limit hint enforced by Hive Gateway.',
  },
  authenticated: {
    label: '@authenticated',
    anchor: 'auth',
    description: 'Federation auth: require an authenticated viewer.',
  },
};

export const API_TERMS = {
  'hive-gateway': {
    label: 'Hive Gateway',
    href: 'https://the-guild.dev/graphql/hive/docs/gateway',
    description:
      'JavaScript / TypeScript federation gateway runtime executing the full GraphQL Mesh transport surface.',
  },
  'hive-console': {
    label: 'Hive Console',
    href: 'https://the-guild.dev/graphql/hive/docs/schema-registry',
    description:
      'Open-source GraphQL schema registry with schema checks, version history, and a supergraph CDN.',
  },
  'apollo-router': {
    label: 'Apollo Router',
    href: 'https://www.apollographql.com/docs/graphos/routing/configuration/overview',
    description:
      'Rust federation router runtime from Apollo; executes GraphQL subgraphs and HTTP/REST Connectors natively.',
  },
  'apollo-graphos': {
    label: 'Apollo GraphOS',
    href: 'https://www.apollographql.com/docs/graphos/platform/quickstart',
    description:
      'Apollo managed schema registry and control plane for federated supergraphs (Rover CLI and Uplink).',
  },
  rover: {
    label: 'Rover',
    href: 'https://www.apollographql.com/docs/rover',
    description: 'Apollo CLI for checking, composing, and publishing subgraphs to Apollo GraphOS.',
  },
  compose: {
    label: 'Mesh Compose',
    href: '/v2/compose',
    description:
      'Composition via Mesh Compose: loaders and hand-written SDL into subgraph or supergraph SDL.',
  },
  'serve-subgraph': {
    label: 'Serve Subgraph',
    href: '/v2/serve-subgraph',
    description:
      'Run one Mesh subgraph SDL as a standalone Federation HTTP endpoint (Hive Gateway subgraph or buildSubgraphSchema).',
  },
  'reading-sdl': {
    label: 'Reading generated SDL',
    href: '/v2/guides/reading-generated-sdl',
    description: 'How to recognize transports, Connect, keys, and selection on emitted SDL.',
  },
};

/** Product and Federation concepts -> `/v2/concepts/*` (hover description, click for page/anchor). */
export const CONCEPTS = {
  mesh: {
    label: 'Mesh',
    href: '/v2/concepts/mesh',
    description: 'Federation framework: sources or SDL -> subgraphs, composition, transports.',
  },
  loaders: {
    label: 'Loaders',
    href: '/v2/concepts/loaders',
    description: 'Omnigraph packages that emit subgraph SDL from upstreams (not runtime fetch).',
  },
  transports: {
    label: 'Transports',
    href: '/v2/concepts/transports',
    description: 'Gateway runtime packages that execute Mesh / Connect directives upstream.',
  },
  connectors: {
    label: 'HTTP/REST Connectors',
    href: '/v2/concepts/connectors',
    description: 'HTTP/REST Connectors: @connect / @source mapping (not Mesh-only protocols).',
  },
  federation: {
    label: 'Federation',
    href: '/v2/concepts/federation',
    description: 'Standardized type merging: entities/@key plus a federation gateway runtime.',
  },
  'federation-definitions': {
    label: 'Federation definitions',
    href: '/v2/concepts/federation-definitions',
    description:
      'Plain-language definitions for supergraph, subgraph, composition, validation, satisfiability, entity, and entity resolution.',
  },
  supergraph: {
    label: 'supergraph',
    href: '/v2/concepts/federation-definitions#supergraph',
    description:
      'Unified composed GraphQL schema built from one or more subgraphs and served by a federation gateway.',
  },
  subgraph: {
    label: 'subgraph',
    href: '/v2/concepts/federation-definitions#subgraph',
    description:
      'Individual GraphQL schema (or Mesh-generated SDL) representing one service or data source inside a supergraph.',
  },
  validation: {
    label: 'validation',
    href: '/v2/concepts/federation-definitions#validation',
    description:
      'Checking subgraph schemas and the composed supergraph for syntax, directive, type, and breaking-change errors.',
  },
  satisfiability: {
    label: 'satisfiability check',
    href: '/v2/concepts/federation-definitions#satisfiability-check',
    description:
      'Composition check proving the gateway can plan and resolve every queryable field path across subgraphs.',
  },
  entity: {
    label: 'entity',
    href: '/v2/concepts/federation-definitions#entity',
    description:
      'Object type shared across multiple subgraphs and identified by one or more @key fields.',
  },
  'entity-resolution': {
    label: 'entity resolution',
    href: '/v2/concepts/federation-definitions#entity-resolution',
    description:
      'How a federation gateway fills fields on an entity from another subgraph via @key, _entities, entity: true, @lookup, or @merge.',
  },
  key: {
    label: '@key',
    href: '/v2/concepts/federation-definitions#key',
    description:
      'Federation directive marking the primary key fields that identify an entity across subgraphs.',
  },
  shareable: {
    label: '@shareable',
    href: '/v2/concepts/federation-definitions#shareable',
    description:
      'Federation directive allowing multiple subgraphs to resolve the same field on an object type.',
  },
  router: {
    label: 'router',
    href: '/v2/concepts/federation-definitions#router-and-gateway',
    description:
      'Entry-point runtime (Hive Gateway or Apollo Router) that reads the supergraph and plans queries across subgraphs.',
  },
  stitching: {
    label: 'Schema Stitching',
    href: '/v2/concepts/stitching',
    description:
      'Programmatic type-merging runtime (stitchSchemas); can run Federation. Not Schema Stitching Directives.',
  },
  gateway: {
    label: 'Gateway',
    href: '/v2/concepts/gateway',
    description: 'Runtime that executes the graph (federation gateway peers in GraphQL Mesh).',
  },
  composition: {
    label: 'Composition',
    href: '/v2/concepts/federation-definitions#composition',
    description: 'Combining subgraph SDL into a supergraph (Mesh Compose, Hive, Rover, ...).',
  },
  'schema-registry': {
    label: 'Schema registry',
    href: '/v2/concepts/federation-definitions#schema-registry',
    description: 'Stores and distributes versioned subgraph and supergraph SDL.',
  },
};

/** Protocol families -> `/v2/protocols/{slug}` (hover description, click for page). */
export const PROTOCOLS = {
  'http-rest': {
    label: 'HTTP / REST',
    slug: 'http-rest',
    description:
      'HTTP/REST Connectors protocol: OpenAPI, JSON Schema, OData, SOAP-as-Connect (@connect / @source).',
  },
  sql: {
    label: 'SQL',
    slug: 'sql',
    description: 'Mesh SQL protocol: @sql kinds (ROW / ROWS / CRUD), transport-sql (Hive Gateway).',
  },
  mongo: {
    label: 'Mongo',
    slug: 'mongo',
    description: 'Mesh Mongo protocol: @mongo__* ops, transport-mongo (Hive Gateway).',
  },
  neo4j: {
    label: 'Neo4j',
    slug: 'neo4j',
    description:
      'Neo4j protocol: native @neo4j/graphql @node / @relationship; Mesh stamps transport-neo4j.',
  },
  thrift: {
    label: 'Thrift',
    slug: 'thrift',
    description:
      'Thrift protocol: binary @thrift__rpc or TJSON @connect from the same .thrift IDL.',
  },
  protobuf: {
    label: 'Protobuf / gRPC',
    slug: 'protobuf',
    description: 'Protobuf / gRPC protocol: @protobuf__rpc field-number maps, transport-protobuf.',
  },
  graphql: {
    label: 'GraphQL HTTP',
    slug: 'graphql',
    description:
      'GraphQL HTTP / Federation subgraphs: loadGraphQLHTTPSubgraph, transport kind http.',
  },
};
