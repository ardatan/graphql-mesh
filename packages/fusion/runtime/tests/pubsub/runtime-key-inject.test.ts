import { buildSchema, parse, print } from 'graphql';
import { handleFederationSupergraph } from '../../src/federation/supergraph.js';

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

  it('projects unkeyed payloads through inline fragments and omits sibling inject sources', async () => {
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
        auditItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_audited", selection: "{ secret }" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
        name: String!
        secret: String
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
            updateItem: { id: '1', name: 'One', secret: 'nope' },
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            ... on Item {
              name
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published).toEqual([{ topic: 'item_updated', payload: { name: 'One' } }]);
  });

  it('merges repeated list selections once for unkeyed publish', async () => {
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
        details: [ItemDetails!]!
      }

      type ItemDetails @join__type(graph: EVENTS) {
        first: String
        second: String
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
            updateItem: {
              details: [
                { first: 'a', second: 'b' },
                { first: 'c', second: 'd' },
              ],
            },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            details {
              first
            }
            details {
              second
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        updateItem: {
          details: [
            { first: 'a', second: 'b' },
            { first: 'c', second: 'd' },
          ],
        },
      },
    });
    expect(published).toEqual([
      {
        topic: 'item_updated',
        payload: {
          details: [
            { first: 'a', second: 'b' },
            { first: 'c', second: 'd' },
          ],
        },
      },
    ]);
  });

  it('honors @skip and merges nested unkeyed selections', async () => {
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
        name: String!
        secret: String
        details: ItemDetails
      }

      type ItemDetails @join__type(graph: EVENTS) {
        first: String
        second: String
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
            updateItem: {
              name: 'One',
              secret: 'nope',
              details: { first: 'a', second: 'b' },
            },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation ($skipSecret: Boolean!) {
          updateItem {
            name
            secret @skip(if: $skipSecret)
            details {
              first
            }
            details {
              second
            }
          }
        }
      `),
      variables: { skipSecret: true },
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        updateItem: {
          name: 'One',
          details: { first: 'a', second: 'b' },
        },
      },
    });
    expect(published).toEqual([
      {
        topic: 'item_updated',
        payload: { name: 'One', details: { first: 'a', second: 'b' } },
      },
    ]);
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
        createProduct: Product!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "product_added", selection: "{ id title: name }" }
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
        // Return source fields only under the aliases the hop document selects.
        const printed = print(execReq.document);
        const createProduct: Record<string, unknown> = {};
        for (const m of printed.matchAll(/([_A-Za-z]\w*)\s*:\s*id\b/g)) {
          createProduct[m[1]!] = '9';
        }
        if (!Object.keys(createProduct).some(k => k === 'id' || k.endsWith('_id'))) {
          if (/\bid\b/.test(printed) && !printed.includes(': id')) {
            createProduct.id = '9';
          }
        }
        for (const m of printed.matchAll(/([_A-Za-z]\w*)\s*:\s*name\b/g)) {
          createProduct[m[1]!] = 'Lamp';
        }
        if (![...Object.keys(createProduct)].some(k => k === 'name' || k.endsWith('_name'))) {
          if (/\bname\b/.test(printed) && !printed.includes(': name')) {
            createProduct.name = 'Lamp';
          }
        }
        return { data: { createProduct } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          createProduct {
            id
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { createProduct: { id: '9' } } });
    expect(published).toEqual([{ topic: 'product_added', payload: { id: '9', title: 'Lamp' } }]);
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

  it('publishes a concrete key stub when @pubsubPublish returns an interface', async () => {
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
      directive @join__implements(graph: join__Graph!, interface: String!) repeatable on OBJECT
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
        createNode(name: String!): Node!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "node_added" }
          )
      }

      interface Node @join__type(graph: EVENTS) {
        id: ID!
      }

      type Product implements Node
        @join__implements(graph: EVENTS, interface: "Node")
        @join__type(graph: EVENTS, key: "id") {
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
        const createNode: Record<string, unknown> = {
          __typename: 'Product',
          name: 'Gadget',
        };
        if (aliasMatch) {
          createNode[aliasMatch[1]!] = '7';
        } else if (/\bid\b/.test(printed)) {
          createNode.id = '7';
        }
        return { data: { createNode } };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          createNode(name: "Gadget") {
            ... on Product {
              name
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({ data: { createNode: { name: 'Gadget' } } });
    expect(published).toEqual([
      { topic: 'node_added', payload: { __typename: 'Product', id: '7' } },
    ]);
  });
});
