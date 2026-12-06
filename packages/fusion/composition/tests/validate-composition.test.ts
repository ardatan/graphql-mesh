import { parse } from 'graphql';
import { composeAnnotatedSubgraphs } from '../src/index.js';

describe('shared subgraph directive validation', () => {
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
          directive @pubsubOperation(pubsubTopic: String!) on FIELD_DEFINITION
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

  it('applies the SCHEMA-only @transport check to interface types and fields', () => {
    const interfaceSdl = (placement: 'type' | 'field') => /* GraphQL */ `
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
      directive @transport(kind: String!) repeatable on SCHEMA
      interface Node ${placement === 'type' ? '@transport(kind: "http")' : ''} {
        id: ID! ${placement === 'field' ? '@transport(kind: "http")' : ''}
      }
      type Query {
        node: Node
      }
    `;
    for (const placement of ['type', 'field'] as const) {
      const result = composeAnnotatedSubgraphs([
        { name: 'a', url: 'http://a/graphql', typeDefs: parse(interfaceSdl(placement)) },
      ]);
      expect(result.supergraphSdl).toBeUndefined();
      expect(result.errors?.some(e => e.message.includes('@transport is SCHEMA-only'))).toBe(true);
    }
  });

  it('only checks @hoist.pathConfig for Mesh @hoist imported from a Mesh link', () => {
    const userHoist = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          directive @hoist(pathConfig: String!) on FIELD_DEFINITION
          type Query {
            name: String @hoist(pathConfig: "display")
          }
        `),
      },
    ]);
    expect(userHoist.errors).toBeUndefined();
    expect(userHoist.supergraphSdl).toBeDefined();
  });

  it('rejects @hoist imported from a non-core Mesh spec', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@hoist"])
          scalar HoistPathConfig
          directive @hoist(pathConfig: HoistPathConfig) on FIELD_DEFINITION
          type Query {
            name: String @hoist(pathConfig: ["user", "name"])
          }
        `),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(
      result.errors?.some(e =>
        e.message.includes(
          '@hoist belongs to https://specs.graphql-mesh.dev/core/v0.1, not pubsub/v0.1',
        ),
      ),
    ).toBe(true);
  });

  it('checks pathConfig on namespaced @mesh__hoist from a core link with as and no import', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", as: "mesh")
          scalar HoistPathConfig
          directive @mesh__hoist(pathConfig: HoistPathConfig) on FIELD_DEFINITION
          type Query {
            name: String @mesh__hoist(pathConfig: "user.name")
          }
        `),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(
      result.errors?.some(e =>
        e.message.includes('@hoist.pathConfig must be an array on Query.name'),
      ),
    ).toBe(true);
  });

  it('does not require a Mesh pubsub @link for @pubsubPublish imported from a non-Mesh spec', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://example.com/events/v1.0", import: ["@pubsubPublish"])
          directive @link(url: String!, import: [String]) repeatable on SCHEMA
          directive @pubsubPublish(topic: String!) on FIELD_DEFINITION
          type Query {
            ok: Boolean
          }
          type Mutation {
            createItem: String @pubsubPublish(topic: "item_created")
          }
        `),
      },
    ]);
    expect(result.errors).toBeUndefined();
    expect(result.supergraphSdl).toBeDefined();
  });

  it('rejects linked Mesh @transport on a scalar', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
          directive @transport(kind: String!) repeatable on SCHEMA
          scalar Token @transport(kind: "http")
          type Query {
            token: Token
          }
        `),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(
      result.errors?.some(e =>
        e.message.includes('@transport is SCHEMA-only; found on type "Token"'),
      ),
    ).toBe(true);
  });

  it('does not treat an unlinked user-defined @pubsubPublish on INTERFACE as Mesh PubSub', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          directive @pubsubPublish(topic: String!) on INTERFACE
          interface Event @pubsubPublish(topic: "events") {
            id: ID!
          }
          type Query {
            event: Event
          }
        `),
      },
    ]);
    expect(result.errors).toBeUndefined();
    expect(result.supergraphSdl).toBeDefined();
  });

  it('still requires a pubsub @link for legacy FIELD_DEFINITION @pubsubPublish usage', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'a',
        url: 'http://a/graphql',
        typeDefs: parse(/* GraphQL */ `
          directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
          type Query {
            ok: Boolean
          }
          type Mutation {
            createItem: String @pubsubPublish(pubsubTopic: "item_created")
          }
        `),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(
      result.errors?.some(e =>
        e.message.includes('Mesh pubsub directives are used but no supported pubsub @link'),
      ),
    ).toBe(true);
  });
});
