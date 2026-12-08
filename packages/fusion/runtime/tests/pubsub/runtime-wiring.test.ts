import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../../src/utils.js';
import { buildPubSubSupergraph } from '../transport-entry-map-helpers.js';

describe('pubsub publish/subscribe runtime wiring', () => {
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

  it.each([
    {
      name: 'a synchronous throw',
      publish: () => {
        throw new Error('publish failed');
      },
    },
    { name: 'a rejected promise', publish: () => Promise.reject(new Error('publish failed')) },
  ])(
    'ignores @pubsubPublish failures from $name without failing the mutation',
    async ({ publish }) => {
      const { supergraphSdl, unifiedGraph } = buildPubSubSupergraph(
        'https://specs.graphql-mesh.dev/pubsub/v0.1',
      );
      const publishCalls: unknown[] = [];
      const pubsub = {
        publish(topic: string, payload: unknown) {
          publishCalls.push({ topic, payload });
          return publish();
        },
        subscribe: () => (async function* () {})(),
      };
      const { executor } = handleFederationSupergraph({
        unifiedGraph,
        getUnifiedGraphSDL: () => supergraphSdl,
        onSubgraphExecute() {
          return { data: { createItem: { id: '1', name: 'Widget' } } };
        },
      });
      const result = await executor({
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
      expect(result).toEqual({ data: { createItem: { id: '1', name: 'Widget' } } });
      expect(publishCalls).toEqual([
        { topic: 'item_created', payload: { id: '1', name: 'Widget' } },
      ]);
    },
  );
});
