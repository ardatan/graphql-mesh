/* eslint-disable import/no-extraneous-dependencies */
import { join } from 'path';
import { MemPubSub } from '@graphql-hive/pubsub';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import JsonSchemaHandler from '@graphql-mesh/json-schema';
import BareMerger from '@graphql-mesh/merger-bare';
import StitchingMerger from '@graphql-mesh/merger-stitching';
import OpenAPIHandler from '@graphql-mesh/openapi';
import { InMemoryStoreStorageAdapter, MeshStore } from '@graphql-mesh/store';
import { defaultImportFn } from '@graphql-mesh/utils';
import { isAsyncIterable } from '@graphql-tools/utils';
import { Response } from '@whatwg-node/fetch';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import { getMesh } from '../src/get-mesh.js';

describe('getMesh generated pubsub subscriptions', () => {
  const baseDir = __dirname;
  let cache: InMemoryLRUCache;
  let pubsub: MemPubSub;
  let store: MeshStore;
  beforeEach(() => {
    cache = new InMemoryLRUCache();
    pubsub = new MemPubSub();
    store = new MeshStore('test', new InMemoryStoreStorageAdapter(), {
      readonly: false,
      validate: false,
    });
    globalThis.process!.env!.NODE_ENV = 'test';
  });

  it.each([StitchingMerger, BareMerger])(
    'executes generated JSON Schema subscriptions through %p',
    async Merger => {
      await using mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger: new Merger({ store, cache, pubsub, log }),
        sources: [
          {
            name: 'events',
            handler: new JsonSchemaHandler({
              name: 'events',
              config: {
                endpoint: 'http://example.test',
                operations: [
                  {
                    type: 'Query',
                    field: 'status',
                    path: '/status',
                    responseSchema: { type: 'string' },
                  },
                  {
                    type: 'Subscription',
                    field: 'event',
                    pubsubTopic: 'events.{args.id}',
                    argTypeMap: { id: { type: 'string' } },
                    responseSample: { text: 'hello' },
                  },
                ],
              },
              baseDir,
              store,
              cache,
              pubsub,
              log,
              importFn: defaultImportFn,
            }),
          },
        ],
        fetchFn: () => Promise.resolve(Response.json('ok')),
      });
      const field = mesh.rawSources[0].schema.getSubscriptionType().getFields().event;
      expect(field.subscribe).toBeUndefined();
      expect(await mesh.execute('{ status }')).toEqual({ data: { status: 'ok' } });

      const subscribe = jest.spyOn(pubsub, 'subscribe');
      const stream = await mesh.subscribe(
        'subscription Events($id: String!) { alias: event(id: $id) { text } }',
        { id: '42' },
      );
      if (!isAsyncIterable(stream)) {
        throw new Error(JSON.stringify(stream));
      }
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(subscribe).toHaveBeenCalledWith('events.42');
      const iterator = stream[Symbol.asyncIterator]();
      for (const text of ['hello', 'again']) {
        const next = iterator.next();
        await pubsub.publish('events.42', { text });
        await expect(next).resolves.toEqual({
          done: false,
          value: { data: { alias: { text } } },
        });
      }
      await iterator.return?.();
    },
  );

  it('executes generated OpenAPI callbacks through the stitch backbone', async () => {
    const { exampleApi7, pubsub: devicePubsub } =
      await import('../../../loaders/openapi/tests/example_api7_server.js');
    await using mesh = await getMesh({
      cache,
      pubsub: devicePubsub,
      log,
      merger: new StitchingMerger({ store, cache, pubsub: devicePubsub, log }),
      sources: [
        {
          name: 'devices',
          handler: new OpenAPIHandler({
            name: 'devices',
            config: {
              endpoint: 'http://127.0.0.1:3000/api',
              source: './fixtures/example_oas7.json',
            },
            baseDir: join(baseDir, '../../../loaders/openapi/tests'),
            store,
            cache,
            pubsub: devicePubsub,
            log,
            importFn: defaultImportFn,
          }),
        },
      ],
      fetchFn: exampleApi7.fetch as any,
    });
    expect(
      mesh.rawSources[0].schema.getSubscriptionType().getFields().devicesEventListener.subscribe,
    ).toBeUndefined();
    const stream = await mesh.subscribe(/* GraphQL */ `
      subscription {
        devicesEventListener(method: "POST", userName: "Carlos") {
          name
          status
        }
      }
    `);
    if (!isAsyncIterable(stream)) {
      throw new Error(JSON.stringify(stream));
    }
    const iterator = stream[Symbol.asyncIterator]();
    const next = iterator.next();
    const deviceInput = { name: 'Bot', userName: 'Carlos', status: false };
    await expect(
      mesh.execute(
        /* GraphQL */ `
          mutation CreateDevice($deviceInput: Device_Input!) {
            createDevice(input: $deviceInput) {
              ... on Device {
                name
                userName
                status
              }
            }
          }
        `,
        { deviceInput },
      ),
    ).resolves.toEqual({ data: { createDevice: deviceInput } });
    await expect(next).resolves.toEqual({
      done: false,
      value: { data: { devicesEventListener: { name: 'Bot', status: false } } },
    });
    await iterator.return?.();
  });
});
