import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../../../src/utils.js';
import { buildPubSubSupergraph } from '../../transport-entry-map-helpers.js';

describe('pubsub publish/subscribe runtime wiring: core', () => {
  it('accepts pubsub/v0.1 and wires @pubsubOperation / @pubsubPublish by name on supergraph runtime', async () => {
    const { supergraphSdl, unifiedGraph } = buildPubSubSupergraph(
      'https://specs.graphql-mesh.dev/pubsub/v0.1',
    );

    expect(() =>
      getTransportEntryMapUsingFusionAndFederationDirectives(unifiedGraph),
    ).not.toThrow();

    const published: Array<{ topic: string; payload: unknown }> = [];
    const subscribedTopics: string[] = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe(topic: string) {
        subscribedTopics.push(topic);
        return (async function* () {
          yield { id: '1', name: 'Widget' };
        })();
      },
    };

    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return { data: { createItem: { id: '1', name: 'Widget' } } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          createItem(name: "Widget") {
            id
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: { createItem: { id: '1', name: 'Widget' } },
    });
    expect(published).toEqual([{ topic: 'item_created', payload: { id: '1', name: 'Widget' } }]);

    const subRes = await executor({
      document: parse(/* GraphQL */ `
        subscription {
          itemCreated {
            id
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(Symbol.asyncIterator in Object(subRes)).toBe(true);
    const events: unknown[] = [];
    for await (const event of subRes as AsyncIterable<unknown>) {
      events.push(event);
    }
    expect(subscribedTopics).toEqual(['item_created']);
    expect(events).toEqual([{ data: { itemCreated: { id: '1', name: 'Widget' } } }]);
  });

  it('applies selection and interpolates pubsubTopic on publish and subscribe', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        ) {
        query: Query
        mutation: Mutation
        subscription: Subscription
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
        updateItem(id: ID!, name: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated.{$args.id}", selection: "{ id title: name }" }
          )
      }

      type Subscription @join__type(graph: EVENTS) {
        itemUpdated(id: ID!): ItemPayload
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubOperation"
            args: { pubsubTopic: "item_updated.{$args.id}" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
        name: String!
      }

      type ItemPayload @join__type(graph: EVENTS) {
        id: ID!
        title: String!
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const subscribedTopics: string[] = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe(topic: string) {
        subscribedTopics.push(topic);
        return (async function* () {
          yield { id: '7', title: 'Gadget' };
        })();
      },
    };

    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return { data: { updateItem: { id: '7', name: 'Gadget' } } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem(id: "7", name: "Gadget") {
            id
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: { updateItem: { id: '7', name: 'Gadget' } },
    });
    expect(published).toEqual([{ topic: 'item_updated.7', payload: { id: '7', title: 'Gadget' } }]);

    const subRes = await executor({
      document: parse(/* GraphQL */ `
        subscription {
          itemUpdated(id: "7") {
            id
            title
          }
        }
      `),
      context: { pubsub },
    });
    expect(Symbol.asyncIterator in Object(subRes)).toBe(true);
    const events: unknown[] = [];
    for await (const event of subRes as AsyncIterable<unknown>) {
      events.push(event);
    }
    expect(subscribedTopics).toEqual(['item_updated.7']);
    expect(events).toEqual([{ data: { itemUpdated: { id: '7', title: 'Gadget' } } }]);
  });
});
