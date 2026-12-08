import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../../../src/utils.js';
import { buildPubSubSupergraph } from '../../transport-entry-map-helpers.js';

describe('pubsub publish/subscribe runtime wiring: nested args', () => {
  it('reuses nested publish args across list items', async () => {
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
        updateGroups: [Group!]!
      }

      type Group @join__type(graph: EVENTS) {
        id: ID!
        notify(id: ID!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "group.{$args.id}" }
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
            updateGroups: [
              { id: 'g1', notify: { id: '7' } },
              { id: 'g2', notify: { id: '7' } },
            ],
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateGroups {
            id
            notify(id: "7") {
              id
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        updateGroups: [
          { id: 'g1', notify: { id: '7' } },
          { id: 'g2', notify: { id: '7' } },
        ],
      },
    });
    expect(published).toEqual([
      { topic: 'group.7', payload: { id: '7' } },
      { topic: 'group.7', payload: { id: '7' } },
    ]);
  });

  it('dedupes fragment spreads when collecting publish args', async () => {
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
        publish(id: ID!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "events.{$args.id}" }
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
        return { data: { publish: { id: '9' } } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        fragment F0 on Mutation {
          publish(id: "9") {
            id
          }
        }
        fragment F1 on Mutation {
          ...F0
          ...F0
        }
        fragment F2 on Mutation {
          ...F1
          ...F1
        }
        mutation {
          ...F2
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { publish: { id: '9' } } });
    expect(published).toEqual([{ topic: 'events.9', payload: { id: '9' } }]);
  });

  it('applies variable defaults for @include when collecting publish args', async () => {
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
        updateItem(id: ID!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item.{$args.id}" }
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
        return { data: { updateItem: { id: '7' } } };
      },
    });

    // Omit $enabled; default true must include the field like GraphQL execution.
    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation Update($enabled: Boolean! = true, $id: ID!) {
          updateItem(id: $id) @include(if: $enabled) {
            id
          }
        }
      `),
      variables: { id: '7' },
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { updateItem: { id: '7' } } });
    expect(published).toEqual([{ topic: 'item.7', payload: { id: '7' } }]);
  });
});
