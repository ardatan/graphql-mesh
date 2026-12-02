export interface RefEntry {
  label: string;
  href: string;
  description: string;
}

export declare const DIRECTIVES: Record<
  | 'connect'
  | 'source'
  | 'meshSource'
  | 'merge'
  | 'lookup'
  | 'is'
  | 'internal'
  | 'transport'
  | 'hoist'
  | 'sql__query'
  | 'sql__mutation'
  | 'sql__relation'
  | 'sql'
  | 'mongo'
  | 'protobuf__rpc'
  | 'thrift__rpc'
  | 'node'
  | 'relationship'
  | 'key'
  | 'composeDirective'
  | 'link'
  | 'resolveTo'
  | 'pubsubOperation'
  | 'pubsubPublish'
  | 'skipAuth'
  | 'rateLimit'
  | 'authenticated',
  RefEntry
>;

export type DirectiveName = keyof typeof DIRECTIVES;

export declare const PROTOCOLS: Record<
  'http-rest' | 'sql' | 'mongo' | 'neo4j' | 'thrift' | 'protobuf' | 'graphql',
  RefEntry
>;

export type ProtocolName = keyof typeof PROTOCOLS;

export declare const CONCEPTS: Record<
  | 'mesh'
  | 'loaders'
  | 'transports'
  | 'connectors'
  | 'federation'
  | 'stitching'
  | 'gateway'
  | 'composition'
  | 'schema-registry',
  RefEntry
>;

export type ConceptName = keyof typeof CONCEPTS;

export declare const API_TERMS: Record<
  'hive-gateway' | 'apollo-router' | 'compose' | 'reading-sdl',
  RefEntry
>;

export type ApiTermName = keyof typeof API_TERMS;
