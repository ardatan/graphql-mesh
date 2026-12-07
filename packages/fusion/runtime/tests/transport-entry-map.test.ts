import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../src/utils.js';

describe('getTransportEntryMapUsingFusionAndFederationDirectives', () => {
  it('does not write resolved transport entries onto the input schema extensions', () => {
    const schema = buildSchema(`
      type Query {
        hello: String
      }
    `);
    const before = schema.extensions;
    getTransportEntryMapUsingFusionAndFederationDirectives(schema, {
      '*': { kind: 'http', location: 'http://example.com/graphql' },
    });
    expect(schema.extensions).toBe(before);
    expect((schema.extensions as any)?.directives?.transport).toBeUndefined();
  });

  it('accepts specs.graphql-mesh.dev @link URLs (v0.1)', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])

        directive @link(
          url: String
          as: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA

        directive @transport(subgraph: String, kind: String, location: String) on SCHEMA

        scalar link__Import

        enum link__Purpose {
          SECURITY
          EXECUTION
        }

        type Query {
          hello: String
        }
      `,
      { assumeValid: true },
    );

    expect(() =>
      getTransportEntryMapUsingFusionAndFederationDirectives(schema, {
        '*': { kind: 'http', location: 'http://example.com/graphql' },
      }),
    ).not.toThrow();
  });

  it('rejects unsupported specs.graphql-mesh.dev versions', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema @link(url: "https://specs.graphql-mesh.dev/core/v9.9", import: ["@transport"])

        directive @link(
          url: String
          as: String
          for: link__Purpose
          import: [link__Import]
        ) repeatable on SCHEMA

        scalar link__Import

        enum link__Purpose {
          SECURITY
          EXECUTION
        }

        type Query {
          hello: String
        }
      `,
      { assumeValid: true },
    );

    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(schema)).toThrow(
      /unsupported Mesh spec "core" version v9\.9/,
    );
  });

  const buildPubSubSupergraph = (linkUrl: string) => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "${linkUrl}", import: ["@pubsubOperation", "@pubsubPublish"]) {
        query: Query
        mutation: Mutation
        subscription: Subscription
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(
        graph: join__Graph!
        key: join__FieldSet
        extension: Boolean! = false
        resolvable: Boolean! = true
        isInterfaceObject: Boolean! = false
      ) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
      directive @join__field(
        graph: join__Graph
        requires: join__FieldSet
        provides: join__FieldSet
        type: String
        external: Boolean
        override: String
        usedOverridden: Boolean
      ) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
      directive @link(
        url: String
        as: String
        for: link__Purpose
        import: [link__Import]
      ) repeatable on SCHEMA

      scalar join__FieldSet
      scalar join__DirectiveArguments
      scalar link__Import
      enum link__Purpose {
        SECURITY
        EXECUTION
      }
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        createItem(name: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_created" }
          )
      }

      type Subscription @join__type(graph: EVENTS) {
        itemCreated: Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubOperation"
            args: { pubsubTopic: "item_created" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
        name: String!
      }
    `;
    return {
      supergraphSdl,
      unifiedGraph: buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true }),
    };
  };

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

  it('collects publish args under interface inline fragments (P1-2)', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT | INTERFACE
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
        updateNodes: [Node!]!
      }

      interface Node @join__type(graph: EVENTS) {
        id: ID!
      }

      type Foo implements Node @join__type(graph: EVENTS) {
        id: ID!
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "foo.{$args.channel}" }
          )
      }

      type Bar implements Node @join__type(graph: EVENTS) {
        id: ID!
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "bar.{$args.channel}" }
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
            updateNodes: [
              { __typename: 'Foo', id: 'f1', notify: { id: '1' } },
              { __typename: 'Bar', id: 'b1', notify: { id: '2' } },
            ],
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateNodes {
            id
            ... on Foo {
              notify(channel: "FOO") {
                id
              }
            }
            ... on Bar {
              notify(channel: "BAR") {
                id
              }
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published.map(p => p.topic)).toEqual(['foo.FOO', 'bar.BAR']);
  });

  it('does not expand abstract return types when the mutation result is null', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT | INTERFACE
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
        updateNode: Node
      }

      interface Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
      }

      type Foo implements Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "foo.{$args.channel}" }
          )
      }

      type Bar implements Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "bar.{$args.channel}" }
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
        return { data: { updateNode: null } };
      },
    });

    // Linear fragment chain (O(depth) document). Old getPossibleTypes fan-out
    // still doubles per level (~1M walks at depth 20); runtime-type walking on
    // a null result must stay bounded and publish nothing.
    const depth = 20;
    const fragments: string[] = [];
    fragments.push(/* GraphQL */ `
      fragment Deep0 on Node {
        ... on Foo {
          notify(channel: "LEAF") {
            id
          }
        }
        ... on Bar {
          notify(channel: "LEAF") {
            id
          }
        }
      }
    `);
    for (let i = 1; i <= depth; i++) {
      fragments.push(/* GraphQL */ `
        fragment Deep${i} on Node {
          child {
            ...Deep${i - 1}
          }
        }
      `);
    }
    const started = Date.now();
    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateNode {
            id
            ...Deep${depth}
          }
        }
        ${fragments.join('\n')}
      `),
      context: { pubsub },
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(mutRes).toEqual({ data: { updateNode: null } });
    expect(published).toEqual([]);
  });

  it('publishes along a concrete abstract chain without fan-out', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT | INTERFACE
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
        updateNode: Node
      }

      interface Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
      }

      type Foo implements Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "foo.{$args.channel}" }
          )
      }

      type Bar implements Node @join__type(graph: EVENTS) {
        id: ID!
        child: Node
        notify(channel: String!): Item
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "bar.{$args.channel}" }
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
            updateNode: {
              __typename: 'Foo',
              id: 'f0',
              child: {
                __typename: 'Bar',
                id: 'b1',
                notify: { id: '1' },
              },
            },
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateNode {
            id
            ... on Foo {
              child {
                ... on Bar {
                  notify(channel: "BAR") {
                    id
                  }
                }
              }
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published).toEqual(['bar.BAR']);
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

  it('rejects older supergraphs importing pubsub directives from core/v0.1', () => {
    const { supergraphSdl, unifiedGraph } = buildPubSubSupergraph(
      'https://specs.graphql-mesh.dev/core/v0.1',
    );

    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(unifiedGraph)).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() =>
      handleFederationSupergraph({
        unifiedGraph,
        getUnifiedGraphSDL: () => supergraphSdl,
        onSubgraphExecute() {
          return { data: {} };
        },
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    const singleImportGraph = buildSchema(/* GraphQL */ `
      type Query {
        hello: String
      }
    `);
    (singleImportGraph.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: '@pubsubPublish' }],
      },
    };
    expect(() => getTransportEntryMapUsingFusionAndFederationDirectives(singleImportGraph)).toThrow(
      /@pubsubPublish belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    const aliasedImportGraph = buildSchema(/* GraphQL */ `
      type Query {
        hello: String
      }
    `);
    (aliasedImportGraph.extensions as any) = {
      directives: {
        link: [
          {
            url: 'https://specs.graphql-mesh.dev/core/v0.1',
            import: [{ name: '@pubsubOperation', as: '@mySub' }],
          },
        ],
      },
    };
    expect(() =>
      getTransportEntryMapUsingFusionAndFederationDirectives(aliasedImportGraph),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });
});

describe('gateway @pubsubPublish key inject (GM-183)', () => {
  it('publishes a key stub and strips injected aliases when the client omits keys', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(
        graph: join__Graph!
        key: join__FieldSet
        extension: Boolean! = false
        resolvable: Boolean! = true
        isInterfaceObject: Boolean! = false
      ) repeatable on OBJECT | INTERFACE
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__FieldSet
      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateProduct(name: String!): Product!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "product_updated" }
          )
      }

      type Product @join__type(graph: EVENTS, key: "id") {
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
      onSubgraphExecute(_name, execReq) {
        // Subgraph returns the product including id even when the client only
        // asked for name; the gateway maps injected aliases from this payload.
        void execReq;
        return {
          data: {
            updateProduct: { id: '7', name: 'Gadget' },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProduct(name: "Gadget") {
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { updateProduct: { name: 'Gadget' } } });
    expect(JSON.stringify(mutRes)).not.toContain('__pubsubPublishKey_');
    expect(published).toEqual([{ topic: 'product_updated', payload: { id: '7' } }]);
  });

  it('keeps the full field value when the return type has no discoverable keys', async () => {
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
        updateItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated" }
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
        return { data: { updateItem: { id: '1', name: 'One' } } };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            id
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(published).toEqual([{ topic: 'item_updated', payload: { id: '1', name: 'One' } }]);
  });

  it('applies explicit selection over injected key and source fields', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(
        graph: join__Graph!
        key: join__FieldSet
        extension: Boolean! = false
        resolvable: Boolean! = true
        isInterfaceObject: Boolean! = false
      ) repeatable on OBJECT | INTERFACE
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__FieldSet
      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateProduct: Product!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "product_updated", selection: "{ id title: name }" }
          )
      }

      type Product @join__type(graph: EVENTS, key: "id") {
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
        return { data: { updateProduct: { id: '9', name: 'Lamp' } } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProduct {
            id
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { updateProduct: { id: '9' } } });
    expect(published).toEqual([{ topic: 'product_updated', payload: { id: '9', title: 'Lamp' } }]);
  });
});
