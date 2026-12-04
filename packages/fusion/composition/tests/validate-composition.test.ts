import { parse } from 'graphql';
import { composeAnnotatedSubgraphs } from '../src/index.js';

describe('shared composition validation', () => {
  it('validates Mesh spec versions, pubsub links, @hoist, and SCHEMA-only @transport in composeAnnotatedSubgraphs', () => {
    const unsupportedSpec = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.graphql-mesh.dev/core/v9.9", import: ["@transport"])
          type Query {
            ok: Boolean
          }
        `),
      },
    ]);
    expect(unsupportedSpec.supergraphSdl).toBeUndefined();
    expect(unsupportedSpec.errors?.some(e => e.message.includes('unsupported Mesh spec'))).toBe(
      true,
    );

    const pubsubUnderCore = composeAnnotatedSubgraphs([
      {
        name: 'events',
        url: 'http://events/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@pubsubOperation"])
            @composeDirective(name: "@pubsubOperation")
          directive @pubsubOperation(pubsubTopic: String) on FIELD_DEFINITION
          type Query {
            ok: Boolean
          }
          type Subscription {
            ping: String @pubsubOperation(pubsubTopic: "ping")
          }
        `),
      },
    ]);
    expect(pubsubUnderCore.supergraphSdl).toBeUndefined();
    expect(
      pubsubUnderCore.errors?.some(e =>
        e.message.includes(
          '@pubsubOperation belongs to https://specs.graphql-mesh.dev/pubsub/v0.1, not core/v0.1',
        ),
      ),
    ).toBe(true);

    const badHoist = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@hoist"])
            @composeDirective(name: "@hoist")
          scalar HoistPathConfig
          directive @hoist(pathConfig: HoistPathConfig) on FIELD_DEFINITION
          type Query {
            name: String @hoist(pathConfig: "user.name")
          }
        `),
      },
    ]);
    expect(badHoist.supergraphSdl).toBeUndefined();
    expect(
      badHoist.errors?.some(e =>
        e.message.includes('@hoist.pathConfig must be an array on Query.name'),
      ),
    ).toBe(true);

    const fieldTransport = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          directive @transport(kind: String!) repeatable on SCHEMA
          type Query {
            ok: Boolean @transport(kind: "http")
          }
        `),
      },
    ]);
    expect(fieldTransport.supergraphSdl).toBeUndefined();
    expect(
      fieldTransport.errors?.some(e =>
        e.message.includes('@transport is SCHEMA-only; found on field "Query.ok"'),
      ),
    ).toBe(true);

    const publicFieldTransport = composeAnnotatedSubgraphs([
      {
        name: 'shipping',
        url: 'http://shipping/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
          directive @transport(mode: String!) on FIELD_DEFINITION
          type Query {
            ok: Boolean @transport(mode: "fast")
          }
        `),
      },
    ]);
    expect(publicFieldTransport.errors).toBeUndefined();
    expect(publicFieldTransport.supergraphSdl).toBeDefined();
  });

  it('validates Federation @lookup and supergraph @merge/@resolveTo in composeAnnotatedSubgraphs', () => {
    const badLookup = composeAnnotatedSubgraphs([
      {
        name: 'products',
        url: 'http://products/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
            @link(
              url: "https://graphql.github.io/graphql-federation-spec/v0.0"
              import: ["@lookup"]
            )
          directive @lookup on FIELD_DEFINITION
          extend type Query {
            products(id: ID!): [Product] @lookup
          }
          type Product @key(fields: "id") {
            id: ID!
          }
        `),
      },
    ]);
    expect(badLookup.supergraphSdl).toBeUndefined();
    expect(badLookup.errors?.some(e => e.message.includes('not a list'))).toBe(true);

    const badMerge = composeAnnotatedSubgraphs([
      {
        name: 'products',
        url: 'http://products/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.6"
              import: ["@key", "@composeDirective"]
            )
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
            @composeDirective(name: "@merge")
          directive @merge(
            subgraph: String
            keyField: String
            keyArg: String
          ) repeatable on FIELD_DEFINITION
          type Query {
            product(id: ID!): Product
              @merge(subgraph: "products", keyField: "id", keyArg: "missing")
          }
          type Product @key(fields: "id") {
            id: ID!
          }
        `),
      },
    ]);
    expect(badMerge.supergraphSdl).toBeUndefined();
    expect(
      badMerge.errors?.some(e => e.message.includes('references unknown argument missing')),
    ).toBe(true);

    const badResolveTo = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
            @composeDirective(name: "@resolveTo")
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            keyField: String
            keysArg: String
          ) on FIELD_DEFINITION
          type Query {
            books: [Book]
          }
          type Book {
            authorId: ID!
            author: String
              @resolveTo(
                sourceName: "missingSubgraph"
                sourceTypeName: "Query"
                sourceFieldName: "author"
              )
          }
        `),
      },
    ]);
    expect(badResolveTo.supergraphSdl).toBeUndefined();
    expect(
      badResolveTo.errors?.some(e =>
        e.message.includes('references unknown subgraph missingSubgraph'),
      ),
    ).toBe(true);
  });
});
