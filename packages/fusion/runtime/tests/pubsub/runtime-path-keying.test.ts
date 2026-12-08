import { buildSchema, parse } from 'graphql';
import { handleFederationSupergraph } from '../../src/federation/supergraph.js';

describe('pubsub publish path keying and abstract walks', () => {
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
});
