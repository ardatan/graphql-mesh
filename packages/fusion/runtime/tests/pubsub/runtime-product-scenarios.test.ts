import { buildSchema, parse, print } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import { handleFederationSupergraph } from '../../src/federation/supergraph.js';

function productScenarioSupergraphSdl() {
  return /* GraphQL */ `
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
    directive @join__type(
      graph: join__Graph!
      key: join__FieldSet
      extension: Boolean! = false
      resolvable: Boolean! = true
      isInterfaceObject: Boolean! = false
    ) repeatable on OBJECT | INTERFACE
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
    ) repeatable on FIELD_DEFINITION
    directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

    scalar join__FieldSet
    scalar join__DirectiveArguments
    scalar link__Import
    enum join__Graph {
      PRODUCTS @join__graph(name: "products", url: "http://localhost:4001/graphql")
    }

    type Query @join__type(graph: PRODUCTS) {
      hello: String
    }

    type Mutation @join__type(graph: PRODUCTS) {
      createProduct(name: String!): Product!
        @join__directive(
          graphs: [PRODUCTS]
          name: "pubsubPublish"
          args: { pubsubTopic: "product_added" }
        )
      updateProduct(id: ID!, name: String!): Product!
        @join__directive(
          graphs: [PRODUCTS]
          name: "pubsubPublish"
          args: { pubsubTopic: "product_updated.{$args.id}" }
        )
    }

    type Subscription @join__type(graph: PRODUCTS) {
      productAdded: Product!
        @join__directive(
          graphs: [PRODUCTS]
          name: "pubsubOperation"
          args: { pubsubTopic: "product_added" }
        )
      productUpdated(id: ID!): Product!
        @join__directive(
          graphs: [PRODUCTS]
          name: "pubsubOperation"
          args: { pubsubTopic: "product_updated.{$args.id}" }
        )
    }

    type Product @join__type(graph: PRODUCTS, key: "id") {
      id: ID!
      name: String!
      description: String
    }
  `;
}

function resolveProductEntities(representations: Array<{ id?: string }> | undefined) {
  return (representations ?? []).map(ref => ({
    __typename: 'Product',
    id: ref.id,
    name: `Roomba X${ref.id}`,
    description: `Description for ${ref.id}`,
  }));
}

function isEntitiesOperation(document: unknown) {
  const text = typeof document === 'string' ? document : print(document as any);
  return text.includes('_entities') || text.includes('representations');
}

describe('gateway product pubsub scenarios (keys-only + topic routing)', () => {
  it('createProduct publishes only id and productAdded hydrates description', async () => {
    await using pubsub = new MemPubSub();
    const supergraphSdl = productScenarioSupergraphSdl();
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });

    const bus: Array<{ topic: string; payload: unknown }> = [];
    const originalPublish = pubsub.publish.bind(pubsub);
    pubsub.publish = ((topic: string, payload: unknown) => {
      bus.push({ topic, payload });
      return originalPublish(topic, payload);
    }) as typeof pubsub.publish;

    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute(_name, execReq) {
        if (isEntitiesOperation(execReq.document)) {
          return {
            data: {
              _entities: resolveProductEntities(
                (execReq.variables as { representations?: Array<{ id?: string }> } | undefined)
                  ?.representations,
              ),
            },
          };
        }
        return {
          data: {
            createProduct: { id: '7', name: 'Gadget', description: 'should-not-reach-bus' },
          },
        };
      },
    });

    const subResult = await executor({
      document: parse(/* GraphQL */ `
        subscription {
          productAdded {
            description
          }
        }
      `),
      context: { pubsub },
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const nextEvent = iter.next();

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
    expect(JSON.stringify(mutRes)).not.toContain('"id"');
    expect(JSON.stringify(mutRes)).not.toContain('__pubsubPublishKey_');
    expect(bus).toEqual([{ topic: 'product_added', payload: { id: '7' } }]);

    await expect(nextEvent).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          productAdded: {
            description: 'Description for 7',
          },
        },
      },
    });
    await iter.return?.();
  });

  it('updateProduct topic product_updated.{$args.id} isolates subscribers without filterBy', async () => {
    await using pubsub = new MemPubSub();
    const supergraphSdl = productScenarioSupergraphSdl();
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });

    const bus: Array<{ topic: string; payload: unknown }> = [];
    const originalPublish = pubsub.publish.bind(pubsub);
    pubsub.publish = ((topic: string, payload: unknown) => {
      bus.push({ topic, payload });
      return originalPublish(topic, payload);
    }) as typeof pubsub.publish;

    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute(_name, execReq) {
        if (isEntitiesOperation(execReq.document)) {
          return {
            data: {
              _entities: resolveProductEntities(
                (execReq.variables as { representations?: Array<{ id?: string }> } | undefined)
                  ?.representations,
              ),
            },
          };
        }
        return {
          data: {
            updateProduct: { id: '1', name: 'Gadget', description: 'should-not-reach-bus' },
          },
        };
      },
    });

    const matchingSub = await executor({
      document: parse(/* GraphQL */ `
        subscription {
          productUpdated(id: "1") {
            description
          }
        }
      `),
      context: { pubsub },
    });
    const otherSub = await executor({
      document: parse(/* GraphQL */ `
        subscription {
          productUpdated(id: "2") {
            description
          }
        }
      `),
      context: { pubsub },
    });
    expect(Symbol.asyncIterator in Object(matchingSub)).toBe(true);
    expect(Symbol.asyncIterator in Object(otherSub)).toBe(true);

    const matchingIter = (matchingSub as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const otherIter = (otherSub as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const matchingNext = matchingIter.next();
    const otherNext = otherIter.next();

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateProduct(id: "1", name: "Gadget") {
            name
          }
        }
      `),
      context: { pubsub },
    });

    expect(mutRes).toEqual({ data: { updateProduct: { name: 'Gadget' } } });
    expect(JSON.stringify(mutRes)).not.toContain('"id"');
    expect(bus).toEqual([{ topic: 'product_updated.1', payload: { id: '1' } }]);

    await expect(matchingNext).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          productUpdated: {
            description: 'Description for 1',
          },
        },
      },
    });

    await expect(
      Promise.race([
        otherNext.then(v => ({ kind: 'event' as const, v })),
        new Promise<{ kind: 'timeout' }>(resolve =>
          setTimeout(() => resolve({ kind: 'timeout' }), 50),
        ),
      ]),
    ).resolves.toEqual({ kind: 'timeout' });

    await matchingIter.return?.();
    await otherIter.return?.();
  });
});
