/* eslint-disable import/no-extraneous-dependencies */

import { Logger } from '@graphql-hive/logger';
import { MemPubSub } from '@graphql-hive/pubsub';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { createMeshHTTPHandler, type MeshHTTPHandler } from '@graphql-mesh/http';
import type { MeshInstance } from '@graphql-mesh/runtime';
import { defaultImportFn } from '@graphql-mesh/utils';
import { TestAgent } from '@newrelic/test-utilities';
import { getTestMesh } from '../../../legacy/testing/getTestMesh.js';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import useMeshNewRelic from '../src/index.js';

describe('New Relic', () => {
  let mesh: MeshInstance;
  let helper: any;
  let httpHandler: MeshHTTPHandler;
  using cache = new InMemoryLRUCache();
  const pubsub = new MemPubSub();
  const baseDir = __dirname;
  beforeAll(async () => {
    // newrelic@14 removed shimmer.registerCoreInstrumentation; TestAgent.makeInstrumented()
    // still calls it. makeFullyInstrumented uses bootstrapInstrumentation instead.
    helper = TestAgent.makeFullyInstrumented();
    mesh = await getTestMesh({
      log,
      cache,
      pubsub,
      additionalEnvelopPlugins: [
        useMeshNewRelic(
          {
            cache,
            pubsub,
            baseDir,
            importFn: defaultImportFn,
          },
          {
            instrumentationApi: helper.getAgentApi().shim,
            agentApi: helper.getAgentApi(),
          },
        ),
      ],
    });
    httpHandler = createMeshHTTPHandler({
      baseDir,
      getBuiltMesh: async () => mesh,
    });
  });
  afterAll(async () => {
    mesh.destroy();
    return helper.unload();
  });
  it('should work', async () => {
    const response = await httpHandler.fetch('/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        query: /* GraphQL */ `
          query Test {
            greetings
          }
        `,
      }),
    });
    const result = await response.json();
    expect(result).toEqual({
      data: {
        greetings: 'This is the `greetings` field of the root `Query` type',
      },
    });
  });
});
