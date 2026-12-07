/* eslint-disable import/no-extraneous-dependencies */
import { join } from 'path';
import { buildSchema, parse, validateSchema } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import GraphQLHandler from '@graphql-mesh/graphql';
import JsonSchemaHandler from '@graphql-mesh/json-schema';
import BareMerger from '@graphql-mesh/merger-bare';
import StitchingMerger from '@graphql-mesh/merger-stitching';
import OpenAPIHandler from '@graphql-mesh/openapi';
import RAMLHandler from '@graphql-mesh/raml';
import { InMemoryStoreStorageAdapter, MeshStore } from '@graphql-mesh/store';
import { defaultImportFn, resolveAdditionalResolversWithoutImport } from '@graphql-mesh/utils';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, printSchemaWithDirectives } from '@graphql-tools/utils';
import { RenameRootFields } from '@graphql-tools/wrap';
import { Response } from '@whatwg-node/fetch';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import { getMesh } from '../src/get-mesh.js';
import type { MeshResolvedSource } from '../src/types.js';

describe('getMesh', () => {
  const baseDir = __dirname;
  let cache: InMemoryLRUCache;
  let pubsub: MemPubSub;
  let store: MeshStore;
  let merger: StitchingMerger;
  beforeEach(() => {
    cache = new InMemoryLRUCache();
    pubsub = new MemPubSub();
    store = new MeshStore('test', new InMemoryStoreStorageAdapter(), {
      readonly: false,
      validate: false,
    });
    merger = new StitchingMerger({
      store,
      cache,
      pubsub,
      log,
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

  it.each([StitchingMerger, BareMerger])(
    'plans subscriptions introduced only by additionalTypeDefs through %p',
    async Merger => {
      await using mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger: new Merger({ store, cache, pubsub, log }),
        sources: [
          createGraphQLSource({
            suffix: '',
            suffixRootTypeNames: false,
            suffixFieldNames: false,
            suffixResponses: false,
          }),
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
      merger,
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

  interface CreateSchemaConfiguration {
    suffix: string;
    suffixRootTypeNames: boolean;
    suffixFieldNames: boolean;
    suffixResponses: boolean;
    delayImport?: boolean;
  }

  function createGraphQLSchema(config: CreateSchemaConfiguration) {
    const queryTypeName = config.suffixRootTypeNames ? `Query${config.suffix}` : 'Query';
    const mutationTypeName = config.suffixRootTypeNames ? `Mutation${config.suffix}` : 'Mutation';
    const subscriptionTypeName = config.suffixRootTypeNames
      ? `Subscription${config.suffix}`
      : 'Subscription';

    return makeExecutableSchema({
      typeDefs: `
          type ${queryTypeName} {
            hello${config.suffixFieldNames ? config.suffix : ''}: String
          }

          type ${mutationTypeName} {
            bye${config.suffixFieldNames ? config.suffix : ''}: String
          }

          type ${subscriptionTypeName} {
            wave${config.suffixFieldNames ? config.suffix : ''}: String
          }

          schema {
            query: ${queryTypeName}
            mutation: ${mutationTypeName}
            subscription: ${subscriptionTypeName}
          }
        `,
      resolvers: {
        [queryTypeName]: {
          [`hello${config.suffixFieldNames ? config.suffix : ''}`]: () =>
            `Hello from service${config.suffixResponses ? config.suffix : ''}`,
        },
        [mutationTypeName]: {
          [`bye${config.suffixFieldNames ? config.suffix : ''}`]: () =>
            `Bye from service${config.suffixResponses ? config.suffix : ''}schema`,
        },
      },
    });
  }

  function createGraphQLSource(config: CreateSchemaConfiguration): MeshResolvedSource {
    const name = `service${config.suffix}`;
    return {
      name,
      handler: new GraphQLHandler({
        baseDir,
        cache,
        pubsub,
        name,
        config: {
          source: `./schema${config.suffix}.ts`,
        },
        store,
        log,
        async importFn(moduleId) {
          if (config.delayImport) {
            await new Promise(r => setTimeout(r, 1));
          }
          if (moduleId.endsWith(`schema${config.suffix}.ts`)) {
            return createGraphQLSchema(config);
          }
          return defaultImportFn(moduleId);
        },
      }),
      transforms: [],
    };
  }

  it('handle sources with different query type names', async () => {
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      sources: new Array(3).fill(0).map((_, i) =>
        createGraphQLSource({
          suffix: i.toString(),
          suffixRootTypeNames: true,
          suffixFieldNames: false,
          suffixResponses: false,
        }),
      ),
      merger,
    });

    expect(printSchemaWithDirectives(mesh.schema)).toMatchInlineSnapshot(`
schema {query:Query mutation:Mutation subscription:Subscription}
type Query {hello:String}
type Mutation {bye:String}
type Subscription {wave:String}

`);

    const result = await mesh.execute(
      `
      {
        hello0
        hello1
        hello2
      }
    `,
      {},
    );

    expect(result).toMatchInlineSnapshot(`
      {
        "data": {},
      }
    `);
  });

  it('can stitch a mutation field to a query field', async () => {
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        createGraphQLSource({
          suffix: 'Foo',
          suffixRootTypeNames: false,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
        createGraphQLSource({
          suffix: 'Bar',
          suffixRootTypeNames: false,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Mutation {
            strikeBack: String
          }
        `),
      ],
      additionalResolvers: {
        Mutation: {
          strikeBack: (root, args, context, info) =>
            context.serviceFoo.Query.helloFoo({ root, args, context, info }),
        },
      },
    });

    const result = await mesh.execute(
      /* GraphQL */ `
        mutation {
          strikeBack
        }
      `,
      {},
    );

    expect(result).toMatchInlineSnapshot(`
      {
        "data": {
          "strikeBack": "Hello from serviceFoo",
        },
      }
    `);
  });

  it('logs the unexpected errors with stack traces in production', async () => {
    globalThis.process!.env!.NODE_ENV = 'production';
    const errorLogSpy = jest.spyOn(log, 'error');
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        createGraphQLSource({
          suffix: 'Foo',
          suffixRootTypeNames: false,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Query {
            throwMe: String
          }
        `),
      ],
      additionalResolvers: {
        Query: {
          throwMe: () => {
            throw new Error('This is an error');
          },
        },
      },
    });

    const result = await mesh.execute(
      /* GraphQL */ `
        query {
          throwMe
        }
      `,
      {},
    );

    expect(result).toMatchInlineSnapshot(`
      {
        "data": {
          "throwMe": null,
        },
        "errors": [
          [GraphQLError: This is an error],
        ],
      }
    `);

    const firstErrorWithStack = String(errorLogSpy.mock.calls[0][0]);
    expect(firstErrorWithStack).toContain('This is an error');
    // Backbone Island invokes the user resolve unbound (same as graphql-js
    // executeField). Arrow property resolvers show `at throwMe`; method
    // shorthand can show `at Object.throwMe`.
    expect(firstErrorWithStack).toMatch(/at (Object\.)?throwMe \(/);
  });

  it('prints errors with stack traces of the original errors in development', async () => {
    globalThis.process!.env!.NODE_ENV = 'development';
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        createGraphQLSource({
          suffix: 'Foo',
          suffixRootTypeNames: false,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Query {
            throwMe: String
          }
        `),
      ],
      additionalResolvers: {
        Query: {
          throwMe: () => {
            throw new Error('This is an error');
          },
        },
      },
    });

    const result = await mesh.execute(
      /* GraphQL */ `
        query {
          throwMe
        }
      `,
      {},
    );

    const error = result.errors[0];
    expect(error.message).toContain('This is an error');
    const serializedOriginalError = error.extensions?.originalError as {
      name: string;
      message: string;
      stack: string[];
    };
    expect(serializedOriginalError?.message).toContain('This is an error');
    expect(serializedOriginalError?.stack).toMatch(/at (Object\.)?throwMe \(/);
  });

  it('generated consistent schema', async () => {
    const sources = [
      createGraphQLSource({
        suffix: 'Large',
        suffixRootTypeNames: true,
        suffixFieldNames: true,
        suffixResponses: true,
        delayImport: true,
      }),
      ...new Array(2).fill(0).map((_, i) =>
        createGraphQLSource({
          suffix: i.toString(),
          suffixRootTypeNames: true,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
      ),
    ];
    const mesh1 = await getMesh({
      cache,
      pubsub,
      log,
      sources,
      merger,
    });

    const mesh2 = await getMesh({
      cache,
      pubsub,
      log,
      sources,
      merger,
    });

    expect(printSchemaWithDirectives(mesh1.schema)).toEqual(
      printSchemaWithDirectives(mesh2.schema),
    );

    expect(printSchemaWithDirectives(mesh1.schema)).toMatchInlineSnapshot(`
schema {query:Query mutation:Mutation subscription:Subscription}
type Query {helloLarge:String hello0:String hello1:String}
type Mutation {byeLarge:String bye0:String bye1:String}
type Subscription {waveLarge:String wave0:String wave1:String}

`);
  });

  it('generates valid schema from multiple JSON Schema sources with bare merger', async () => {
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      sources: [
        {
          name: 'Foo',
          handler: new JsonSchemaHandler({
            baseDir,
            cache,
            pubsub,
            log,
            store,
            importFn: defaultImportFn,
            name: 'Foo',
            config: {
              operations: [
                {
                  type: 'Query',
                  field: 'foo',
                  path: '/foo',
                  responseSample: {
                    bar: 'baz',
                  },
                },
              ],
            },
          }),
        },
        {
          name: 'Bar',
          handler: new JsonSchemaHandler({
            baseDir,
            cache,
            pubsub,
            log,
            store,
            importFn: defaultImportFn,
            name: 'Bar',
            config: {
              operations: [
                {
                  type: 'Query',
                  field: 'bar',
                  path: '/bar',
                  responseSample: {
                    baz: 'qux',
                  },
                },
              ],
            },
          }),
        },
      ],
      merger: new BareMerger({
        cache,
        pubsub,
        log,
        store,
      }),
    });
    const printedSchema = printSchemaWithDirectives(mesh.schema);
    // Connectors apps are stamped via extensions without `directive @connect`
    // defs (Apollo-like loader SDL). Round-trip with assumeValidSDL.
    const parsedSchema = buildSchema(printedSchema, {
      assumeValidSDL: true,
    });
    const validatedErrors = validateSchema(parsedSchema);
    expect(validatedErrors).toHaveLength(0);
  });
});
