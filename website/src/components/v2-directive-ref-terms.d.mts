export interface DirectiveTerm {
  readonly label: string;
  readonly anchor: string;
  readonly description: string;
}

export interface LinkedTerm {
  readonly label: string;
  readonly href: string;
  readonly description: string;
}

export interface ProtocolTerm {
  readonly label: string;
  readonly slug: string;
  readonly description: string;
}

export declare const DIRECTIVES: {
  readonly connect: DirectiveTerm;
  readonly source: DirectiveTerm;
  readonly merge: DirectiveTerm;
  readonly lookup: DirectiveTerm;
  readonly is: DirectiveTerm;
  readonly internal: DirectiveTerm;
  readonly transport: DirectiveTerm;
  readonly sql__query: DirectiveTerm;
  readonly sql__mutation: DirectiveTerm;
  readonly sql__relation: DirectiveTerm;
  readonly sql: DirectiveTerm;
  readonly mongo: DirectiveTerm;
  readonly protobuf__rpc: DirectiveTerm;
  readonly thrift__rpc: DirectiveTerm;
  readonly key: DirectiveTerm;
  readonly shareable: DirectiveTerm;
  readonly composeDirective: DirectiveTerm;
  readonly link: DirectiveTerm;
  readonly resolveTo: DirectiveTerm;
  readonly pubsubOperation: DirectiveTerm;
  readonly pubsubPublish: DirectiveTerm;
  readonly skipAuth: DirectiveTerm;
  readonly rateLimit: DirectiveTerm;
  readonly authenticated: DirectiveTerm;
};

export declare const API_TERMS: {
  readonly 'hive-gateway': LinkedTerm;
  readonly 'hive-console': LinkedTerm;
  readonly 'apollo-router': LinkedTerm;
  readonly 'apollo-graphos': LinkedTerm;
  readonly rover: LinkedTerm;
  readonly compose: LinkedTerm;
  readonly 'serve-subgraph': LinkedTerm;
  readonly 'reading-sdl': LinkedTerm;
};

export declare const CONCEPTS: {
  readonly mesh: LinkedTerm;
  readonly loaders: LinkedTerm;
  readonly transports: LinkedTerm;
  readonly connectors: LinkedTerm;
  readonly federation: LinkedTerm;
  readonly 'federation-definitions': LinkedTerm;
  readonly supergraph: LinkedTerm;
  readonly subgraph: LinkedTerm;
  readonly validation: LinkedTerm;
  readonly satisfiability: LinkedTerm;
  readonly entity: LinkedTerm;
  readonly 'entity-resolution': LinkedTerm;
  readonly key: LinkedTerm;
  readonly shareable: LinkedTerm;
  readonly router: LinkedTerm;
  readonly stitching: LinkedTerm;
  readonly gateway: LinkedTerm;
  readonly composition: LinkedTerm;
  readonly 'schema-registry': LinkedTerm;
};

export declare const PROTOCOLS: {
  readonly 'http-rest': ProtocolTerm;
  readonly sql: ProtocolTerm;
  readonly mongo: ProtocolTerm;
  readonly neo4j: ProtocolTerm;
  readonly thrift: ProtocolTerm;
  readonly protobuf: ProtocolTerm;
  readonly graphql: ProtocolTerm;
};
