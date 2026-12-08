import { buildSchema } from 'graphql';

export function buildPubSubSupergraph(linkUrl: string) {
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
}
