import { buildSchema, GraphQLError, parse, type ExecutionResult } from 'graphql';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';
import { getTransportEntryMapUsingFusionAndFederationDirectives } from '../../../src/utils.js';
import { buildPubSubSupergraph } from '../../transport-entry-map-helpers.js';

describe('pubsub publish/subscribe runtime wiring: failures', () => {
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

  it('suppresses publish when a failed non-null root is selected only through a named fragment', async () => {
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
        createItem(name: String!): Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_created" }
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
          data: { createItem: null },
          errors: [new GraphQLError('boom', { path: ['createItem'] })],
        };
      },
    });
    const result = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          ...MutRoot
        }
        fragment MutRoot on Mutation {
          createItem(name: "Widget") {
            id
            name
          }
        }
      `),
      context: { pubsub },
    })) as ExecutionResult;
    // Publish must not fire on a failed non-null root selected only through a
    // fragment. Do not lock in a non-null `{ createItem: null }` data bag —
    // correct fragment-aware finalization may yield `data: null` instead.
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(published).toEqual([]);
  });
});
