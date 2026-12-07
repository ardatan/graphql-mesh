/* eslint-disable import/no-extraneous-dependencies */
import { buildSchema, parse } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import JsonSchemaHandler from '@graphql-mesh/json-schema';
import BareMerger from '@graphql-mesh/merger-bare';
import StitchingMerger from '@graphql-mesh/merger-stitching';
import OpenAPIHandler from '@graphql-mesh/openapi';
import RAMLHandler from '@graphql-mesh/raml';
import { InMemoryStoreStorageAdapter, MeshStore } from '@graphql-mesh/store';
import { defaultImportFn, resolveAdditionalResolversWithoutImport } from '@graphql-mesh/utils';
import { isAsyncIterable } from '@graphql-tools/utils';
import { RenameRootFields } from '@graphql-tools/wrap';
import { Response } from '@whatwg-node/fetch';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import { getMesh } from '../src/get-mesh.js';

describe('getMesh pubsub subscriptions', () => {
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

  describe.each([JsonSchemaHandler, OpenAPIHandler, RAMLHandler])('%p subscriptions', Handler => {
    it.each([StitchingMerger, BareMerger])(
      'executes annotated source and additional fields through %p',
      async Merger => {
        await using mesh = await getMesh({
          cache,
          pubsub,
          log,
          merger: new Merger({ store, cache, pubsub, log }),
          transforms: [
            new RenameRootFields((operation, fieldName) =>
              operation === 'Subscription' ? `renamed${fieldName}` : fieldName,
            ),
          ],
          sources: [
            {
              name: 'events',
              handler: new Handler({
                name: 'events',
                config: { source: 'http://example.test/events.graphql' },
                baseDir,
                store,
                cache,
                pubsub,
                log,
                importFn: defaultImportFn,
              }),
            },
          ],
          fetchFn: () =>
            Promise.resolve(
              new Response(/* GraphQL */ `
                directive @pubsubOperation(pubsubTopic: String!) on FIELD_DEFINITION
                type Query {
                  hello: String
                }
                type Mutation {
                  bye: String
                }
                type Event {
                  id: ID!
                  text: String
                }
                type Subscription {
                  event(id: ID!): Event @pubsubOperation(pubsubTopic: "event.{args.id}")
                }
              `),
            ),
          additionalTypeDefs: [
            parse(/* GraphQL */ `
              directive @resolveTo(pubsubTopic: String) on FIELD_DEFINITION
              extend type Subscription {
                extra(id: ID!): Event @resolveTo(pubsubTopic: "extra.{args.id}")
              }
            `),
          ],
          additionalResolvers: {
            Query: { hello: () => 'hello' },
            Mutation: { bye: () => 'bye' },
          },
        });
        expect(
          mesh.rawSources[0].schema.getSubscriptionType().getFields().event.subscribe,
        ).toBeUndefined();
        expect(await mesh.execute('{ hello }')).toEqual({ data: { hello: 'hello' } });
        expect(await mesh.execute('mutation { bye }')).toEqual({ data: { bye: 'bye' } });

        const subscribe = jest.spyOn(pubsub, 'subscribe');
        for (const field of ['event', 'extra']) {
          const stream = await mesh.subscribe(
            `subscription Events($id: ID!) { alias: renamed${field}(id: $id) { id text } }`,
            { id: '42' },
          );
          if (!isAsyncIterable(stream)) {
            throw new Error(JSON.stringify(stream));
          }
          expect(subscribe).toHaveBeenLastCalledWith(`${field}.42`);
          const source = subscribe.mock.results.at(-1).value;
          const close = jest.spyOn(source, 'return');
          const iterator = stream[Symbol.asyncIterator]();
          const invalid = iterator.next();
          await pubsub.publish(`${field}.42`, { text: 'missing id' });
          await expect(invalid).resolves.toMatchObject({
            done: false,
            value: {
              data: { alias: null },
              errors: [{ path: ['alias', 'id'] }],
            },
          });
          for (const text of ['first', 'second']) {
            const next = iterator.next();
            await pubsub.publish(`${field}.42`, { id: '42', text });
            await expect(next).resolves.toEqual({
              done: false,
              value: { data: { alias: { id: '42', text } } },
            });
          }
          await iterator.return?.();
          expect(close).toHaveBeenCalledTimes(1);
        }
        expect(subscribe).toHaveBeenCalledTimes(2);
      },
    );
  });

  it.each([StitchingMerger, BareMerger])(
    'plans subscriptions introduced only by additionalTypeDefs through %p',
    async Merger => {
      await using mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger: new Merger({ store, cache, pubsub, log }),
        sources: [
          {
            name: 'source',
            handler: {
              async getMeshSource() {
                return {
                  schema: buildSchema(/* GraphQL */ `
                    type Query {
                      hello: String
                    }
                    type Subscription {
                      wave: String
                    }
                  `),
                };
              },
            },
          },
        ],
        additionalTypeDefs: [
          parse(/* GraphQL */ `
            directive @pubsubOperation(pubsubTopic: String!) on FIELD_DEFINITION
            extend type Subscription {
              event: String @pubsubOperation(pubsubTopic: "extra")
            }
          `),
        ],
      });
      const stream = await mesh.subscribe('subscription { event }');
      if (!isAsyncIterable(stream)) {
        throw new Error(JSON.stringify(stream));
      }
      const iterator = stream[Symbol.asyncIterator]();
      const next = iterator.next();
      await pubsub.publish('extra', 'hello');
      await expect(next).resolves.toEqual({
        done: false,
        value: { data: { event: 'hello' } },
      });
      await iterator.return?.();
    },
  );

  it.each([
    { result: 'text', selection: undefined },
    { result: 'missing', selection: '$.text' },
  ])('preserves custom additional subscription resolvers with %j', async mapping => {
    await using mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger: new StitchingMerger({ store, cache, pubsub, log }),
      sources: [],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          directive @pubsubOperation(pubsubTopic: String!) on FIELD_DEFINITION
          type Query {
            ok: Boolean
          }
          type Subscription {
            event: String @pubsubOperation(pubsubTopic: "ignored")
          }
        `),
      ],
      additionalResolvers: resolveAdditionalResolversWithoutImport({
        targetTypeName: 'Subscription',
        targetFieldName: 'event',
        pubsubTopic: 'custom',
        filterBy: 'root.visible',
        ...mapping,
      }),
    });
    const subscribe = jest.spyOn(pubsub, 'subscribe');
    const stream = await mesh.subscribe('subscription { alias: event }');
    if (!isAsyncIterable(stream)) {
      throw new Error(JSON.stringify(stream));
    }
    const iterator = stream[Symbol.asyncIterator]();
    const next = iterator.next();
    await pubsub.publish('custom', { visible: false, text: 'hidden' });
    await pubsub.publish('custom', { visible: true, text: 'visible' });
    await expect(next).resolves.toEqual({
      done: false,
      value: { data: { alias: 'visible' } },
    });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith('custom');
    await iterator.return?.();
  });
});
