import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../src/federation/supergraph.js';

describe('pubsub publish path keying', () => {
  it('keeps aliased nested publish args per list item (P1-1)', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateProducts: [Product!]!
      }

      type Product @join__type(graph: EVENTS) {
        id: ID!
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "tenant.{$args.channel}" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateProducts: [
              { id: 'p1', a: { id: '1' }, b: { id: '2' } },
              { id: 'p2', a: { id: '3' }, b: { id: '4' } },
            ],
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProducts {
            id
            a: notify(channel: "A") {
              id
            }
            b: notify(channel: "B") {
              id
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published.map(p => p.topic)).toEqual(['tenant.A', 'tenant.B', 'tenant.A', 'tenant.B']);
  });

  it('keeps path-keyed args when a nested parent is null for some list items', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateProducts: [Product]!
      }

      type Product @join__type(graph: EVENTS) {
        id: ID!
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "ch.{$args.channel}" }
          )
        nested: Product
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: string[] = [];
    const pubsub = {
      publish(topic: string) {
        published.push(topic);
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateProducts: [
              { id: 'p0', a: { id: '1' }, nested: null },
              {
                id: 'p1',
                a: { id: '2' },
                nested: { id: 'n1', a: { id: '3' } },
              },
            ],
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProducts {
            id
            a: notify(channel: "A") {
              id
            }
            nested {
              id
              a: notify(channel: "NESTED") {
                id
              }
            }
          }
        }
      `),
      context: { pubsub },
    });
    // Modulo queues mis-assign the second item's `a` to NESTED when item0 skips nested.
    expect(published).toEqual(['ch.A', 'ch.A', 'ch.NESTED']);
  });

  it('skips null list items without shifting path-keyed publish args', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateProducts: [Product]!
      }

      type Product @join__type(graph: EVENTS) {
        id: ID!
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "tenant.{$args.channel}" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: string[] = [];
    const pubsub = {
      publish(topic: string) {
        published.push(topic);
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateProducts: [
              null,
              { id: 'p1', a: { id: '1' }, b: { id: '2' } },
              null,
              { id: 'p3', a: { id: '3' }, b: { id: '4' } },
            ],
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProducts {
            id
            a: notify(channel: "A") {
              id
            }
            b: notify(channel: "B") {
              id
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published).toEqual(['tenant.A', 'tenant.B', 'tenant.A', 'tenant.B']);
  });
});
