import { buildSchema, parse } from 'graphql';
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
});
