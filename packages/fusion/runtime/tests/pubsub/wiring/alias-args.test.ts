import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../../../src/utils.js';
import { buildPubSubSupergraph } from '../../transport-entry-map-helpers.js';

describe('pubsub publish/subscribe runtime wiring: alias args', () => {
  it('keeps coerced args per alias and through fragments for publish topics', async () => {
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
        updateItem(id: ID!, name: String! = "Default"): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated.{$args.id}.{$args.name}" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
        name: String!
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
            first: { id: '1', name: 'One' },
            second: { id: '2', name: 'Default' },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        fragment PublishFields on Mutation {
          second: updateItem(id: $secondId) {
            id
            name
          }
        }
        mutation ($firstId: ID!, $secondId: ID!) {
          first: updateItem(id: $firstId, name: "One") {
            id
            name
          }
          ...PublishFields
        }
      `),
      variables: { firstId: '1', secondId: '2' },
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        first: { id: '1', name: 'One' },
        second: { id: '2', name: 'Default' },
      },
    });
    expect(published).toEqual([
      { topic: 'item_updated.1.One', payload: { id: '1', name: 'One' } },
      { topic: 'item_updated.2.Default', payload: { id: '2', name: 'Default' } },
    ]);
  });

  it('skips @skip aliases so later publish fields keep their own args', async () => {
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
        return { data: { second: { id: '2' } } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation ($on: Boolean!) {
          first: publish(id: "1") @skip(if: $on) {
            id
          }
          second: publish(id: "2") {
            id
          }
        }
      `),
      variables: { on: true },
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { second: { id: '2' } } });
    expect(published).toEqual([{ topic: 'events.2', payload: { id: '2' } }]);
  });
});
