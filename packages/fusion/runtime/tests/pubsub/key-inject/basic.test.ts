import { buildSchema, parse, print } from 'graphql';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';

describe('gateway @pubsubPublish key inject: basic', () => {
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
        createProduct(name: String!): Product!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "product_added" }
          )
      }

      type Product @join__type(graph: EVENTS, key: "id") {
        id: ID!
        name: String!
        description: String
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
        // Return the product key only under the injected alias the hop selects.
        const printed = print(execReq.document);
        const aliasMatch = printed.match(/(__pubsubPublishKey_\d+_Product_id)\s*:\s*id/);
        const createProduct: Record<string, unknown> = { name: 'Gadget' };
        if (aliasMatch) {
          createProduct[aliasMatch[1]!] = '7';
        } else if (/\bid\b/.test(printed)) {
          createProduct.id = '7';
        }
        return { data: { createProduct } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Gadget") {
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { createProduct: { name: 'Gadget' } } });
    expect(JSON.stringify(mutRes)).not.toContain('__pubsubPublishKey_');
    expect(published).toEqual([{ topic: 'product_added', payload: { id: '7' } }]);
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

  it('strips injected key aliases from the response when context.pubsub is absent', async () => {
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
        createProduct(name: String!): Product!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "product_added" }
          )
      }

      type Product @join__type(graph: EVENTS, key: "id") {
        id: ID!
        name: String!
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    let seenDocument = '';
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute(_name, execReq) {
        seenDocument = print(execReq.document);
        return {
          data: {
            createProduct: {
              id: '7',
              name: 'Gadget',
              __pubsubPublishKey_7_Product_id: '7',
            },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Gadget") {
            name
          }
        }
      `),
      context: {},
    });
    // Backbone plan injects keys into hop documents even without pubsub; execute
    // still strips aliases so the client response stays clean.
    expect(seenDocument).toMatch(/__pubsubPublishKey_\d+_Product_id\s*:\s*id/);
    expect(mutRes).toEqual({ data: { createProduct: { name: 'Gadget' } } });
    expect(JSON.stringify(mutRes)).not.toContain('__pubsubPublishKey_');
  });

  it('publishes keyed stubs for list items when the client omits id', async () => {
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
        updateProducts: [Product!]!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "products_updated" }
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
        const printed = print(execReq.document);
        const aliasMatch = printed.match(/(__pubsubPublishKey_\d+_Product_id)\s*:\s*id/);
        const alias = aliasMatch?.[1];
        return {
          data: {
            updateProducts: [
              alias ? { name: 'A', [alias]: '7' } : { name: 'A', id: '7' },
              alias ? { name: 'B', [alias]: '8' } : { name: 'B', id: '8' },
            ],
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProducts {
            name
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: { updateProducts: [{ name: 'A' }, { name: 'B' }] },
    });
    expect(JSON.stringify(mutRes)).not.toContain('__pubsubPublishKey_');
    expect(published).toEqual([
      { topic: 'products_updated', payload: [{ id: '7' }, { id: '8' }] },
    ]);
  });
});
