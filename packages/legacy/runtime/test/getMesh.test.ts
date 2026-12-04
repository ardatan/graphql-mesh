/* eslint-disable import/no-extraneous-dependencies */
import { buildSchema, parse, validateSchema } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import GraphQLHandler from '@graphql-mesh/graphql';
import JsonSchemaHandler from '@graphql-mesh/json-schema';
import FederationMerger from '@graphql-mesh/merger-federation';
import { InMemoryStoreStorageAdapter, MeshStore } from '@graphql-mesh/store';
import { defaultImportFn } from '@graphql-mesh/utils';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { MapperKind, mapSchema, printSchemaWithDirectives, renameType } from '@graphql-tools/utils';
import { RenameRootFields } from '@graphql-tools/wrap';
import { DisposableSymbols } from '@whatwg-node/disposablestack';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import { processConfig } from '../../config/src/process.js';
import { getMesh } from '../src/get-mesh.js';
import type { MeshResolvedSource } from '../src/types.js';

describe('getMesh', () => {
  const baseDir = __dirname;
  let cache: InMemoryLRUCache;
  let pubsub: MemPubSub;
  let store: MeshStore;
  let merger: FederationMerger;
  beforeEach(() => {
    cache = new InMemoryLRUCache();
    pubsub = new MemPubSub();
    store = new MeshStore('test', new InMemoryStoreStorageAdapter(), {
      readonly: false,
      validate: false,
    });
    merger = new FederationMerger({
      store,
      cache,
      pubsub,
      log,
    });
    globalThis.process!.env!.NODE_ENV = 'test';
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
            await new Promise(resolve => setTimeout(resolve, 1));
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
    // Distinct root field names per source: Federation rejects overlapping
    // Subscription fields (cannot be @shareable), so suffix field names.
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      sources: new Array(3).fill(0).map((_, i) =>
        createGraphQLSource({
          suffix: i.toString(),
          suffixRootTypeNames: true,
          suffixFieldNames: true,
          suffixResponses: true,
        }),
      ),
      merger,
    });

    expect(printSchemaWithDirectives(mesh.schema)).toMatchInlineSnapshot(`
schema {query:Query mutation:Mutation subscription:Subscription}
type Query {hello0:String hello1:String hello2:String}
type Mutation {bye0:String bye1:String bye2:String}
type Subscription {wave0:String wave1:String wave2:String}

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
  "data": {
    "hello0": "Hello from service0",
    "hello1": "Hello from service1",
    "hello2": "Hello from service2",
  },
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

  it('composes a supergraph under the hood for multi-source stitching', async () => {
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
    });

    const supergraphSdl = (mesh.schema.extensions as { supergraphSdl?: string } | undefined)
      ?.supergraphSdl;
    expect(supergraphSdl).toEqual(expect.any(String));
    expect(supergraphSdl).toContain('join__Graph');
    // No invented mesh:// transport URLs — join URLs come from `@transport` / compose.
    expect(supergraphSdl).not.toContain('mesh://legacy/');

    const result = await mesh.execute(
      /* GraphQL */ `
        {
          helloFoo
          helloBar
        }
      `,
      {},
    );
    expect(result).toMatchInlineSnapshot(`
      {
        "data": {
          "helloBar": "Hello from serviceBar",
          "helloFoo": "Hello from serviceFoo",
        },
      }
    `);

    await mesh.destroy();
  });

  it('resolves entity hops via under-the-hood supergraph type merging', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!): Author!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_, { id }) => ({ id, name: `Author ${id}` }),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book!
          author(id: ID!): Author!
        }
        type Book {
          id: ID!
          title: String!
          author: Author!
        }
        type Author {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          book: (_, { id }) => ({
            id,
            title: `Book ${id}`,
            author: { id: '1' },
          }),
          author: (_, { id }) => ({ id }),
        },
      },
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'authors',
          handler: {
            getMeshSource: async () => ({ schema: authorsSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'books',
          handler: {
            getMeshSource: async () => ({ schema: booksSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
    });

    const supergraphSdl = (mesh.schema.extensions as { supergraphSdl?: string } | undefined)
      ?.supergraphSdl;
    expect(supergraphSdl).toEqual(expect.any(String));
    // Semantic conventions stamp Federation Spec @lookup (or Mesh @merge).
    expect(supergraphSdl).toMatch(/name:\s*"(merge|lookup)"|@(merge|lookup)/);

    const result = await mesh.execute(
      /* GraphQL */ `
        {
          book(id: "42") {
            id
            title
            author {
              id
              name
            }
          }
        }
      `,
      {},
    );
    expect(result).toMatchInlineSnapshot(`
      {
        "data": {
          "book": {
            "author": {
              "id": "1",
              "name": "Author 1",
            },
            "id": "42",
            "title": "Book 42",
          },
        },
      }
    `);

    await mesh.destroy();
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
      merger: new FederationMerger({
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

  it('plans @resolveTo in additionalTypeDefs on the backbone without synthesized classic resolvers', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authorById(id: ID!): Author
          authorsByIds(ids: [ID!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authorById: (_, { id }: { id: string }) => ({ id, name: `Author ${id}` }),
          authorsByIds: (_, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, name: `Batched ${id}` })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          title: String!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', title: 'Dune', authorId: 'a1' },
            { id: 'b2', title: 'Foundation', authorId: 'a2' },
          ],
        },
      },
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'authors',
          handler: {
            getMeshSource: async () => ({ schema: authorsSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'books',
          handler: {
            getMeshSource: async () => ({ schema: booksSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Book {
            author: Author
              @resolveTo(
                sourceName: "authors"
                sourceTypeName: "Query"
                sourceFieldName: "authorById"
                sourceArgs: { id: "{root.authorId}" }
              )
            batchedAuthor: Author
              @resolveTo(
                sourceName: "authors"
                sourceTypeName: "Query"
                sourceFieldName: "authorsByIds"
                keyField: "authorId"
                keysArg: "ids"
              )
            customLabel: String
          }
        `),
      ],
      additionalResolvers: {
        Book: {
          customLabel: (book: { title: string }) => `Classic:${book.title}`,
        },
      },
    });

    const result = await mesh.execute(
      /* GraphQL */ `
        {
          books {
            title
            author {
              name
            }
            batchedAuthor {
              name
            }
            customLabel
          }
        }
      `,
      {},
    );
    expect(result).toEqual({
      data: {
        books: [
          {
            title: 'Dune',
            author: { name: 'Author a1' },
            batchedAuthor: { name: 'Batched a1' },
            customLabel: 'Classic:Dune',
          },
          {
            title: 'Foundation',
            author: { name: 'Author a2' },
            batchedAuthor: { name: 'Batched a2' },
            customLabel: 'Classic:Foundation',
          },
        ],
      },
    });

    await mesh.destroy();
  });

  it('builds a local-only mesh from additionalTypeDefs and additionalResolvers when there are no sources', async () => {
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          type Query {
            hello(name: String): String
          }
        `),
      ],
      additionalResolvers: {
        Query: {
          hello: (_: unknown, { name }: { name?: string }) => `Hello ${name ?? 'world'}`,
        },
      },
    });
    const result = await mesh.execute(
      /* GraphQL */ `
        {
          hello(name: "Mesh")
        }
      `,
      {},
    );
    expect(result).toEqual({ data: { hello: 'Hello Mesh' } });
    expect(validateSchema(mesh.schema)).toHaveLength(0);
    await mesh.destroy();
  });

  it('keeps duplicated Subscription root fields across sources loadable and lets the last source win', async () => {
    const createSource = (name: string, extraFields: string[]) =>
      makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            ${name}Query: String
          }
          type Subscription {
            updated: String
            ${extraFields.map(field => `${field}: String`).join('\n')}
          }
        `,
        resolvers: {
          Query: { [`${name}Query`]: () => name },
          Subscription: {
            updated: {
              subscribe: async function* () {
                yield name;
              },
              resolve: (value: string) => value,
            },
            ...Object.fromEntries(
              extraFields.map(field => [
                field,
                {
                  subscribe: async function* () {
                    yield `${name}:${field}`;
                  },
                  resolve: (value: string) => value,
                },
              ]),
            ),
          },
        },
      });
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'first',
          handler: {
            getMeshSource: async () => ({ schema: createSource('first', ['onlyFirst']) }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'second',
          handler: {
            getMeshSource: async () => ({ schema: createSource('second', []) }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
    });

    expect(Object.keys(mesh.schema.getSubscriptionType()!.getFields()).sort()).toEqual([
      'onlyFirst',
      'updated',
    ]);
    expect(validateSchema(mesh.schema)).toHaveLength(0);

    const firstValue = async (query: string) => {
      const iterator = (await mesh.subscribe(query, {})) as AsyncIterableIterator<any>;
      const { value } = await iterator.next();
      await iterator.return?.();
      return value;
    };
    expect(
      await firstValue(/* GraphQL */ `
        subscription {
          updated
        }
      `),
    ).toEqual({
      data: { updated: 'second' },
    });
    expect(
      await firstValue(/* GraphQL */ `
        subscription {
          onlyFirst
        }
      `),
    ).toEqual({
      data: { onlyFirst: 'first:onlyFirst' },
    });
    await mesh.destroy();
  });

  it('keeps handler-provided merge config (argsFromKeys) for entity lookups across sources', async () => {
    const catalogSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products: [Product!]!
        }
        type Product {
          sku: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          products: () => [
            { sku: 's1', name: 'Hammer' },
            { sku: 's2', name: 'Saw' },
          ],
        },
      },
    });
    const lookups: Array<{ skus: string[]; tenant: string }> = [];
    const pricingSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricesBySkus(skus: [String!]!, tenant: String!): [Product]
        }
        type Product {
          sku: String!
          price: Int
        }
      `,
      resolvers: {
        Query: {
          pricesBySkus: (_: unknown, args: { skus: string[]; tenant: string }) => {
            lookups.push(args);
            return args.skus.map(sku => ({ sku, price: args.tenant === 'west' ? 100 : -1 }));
          },
        },
      },
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'catalog',
          handler: {
            getMeshSource: async () => ({ schema: catalogSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'pricing',
          handler: {
            getMeshSource: async () => ({
              schema: pricingSchema,
              merge: {
                Product: {
                  selectionSet: '{ sku }',
                  fieldName: 'pricesBySkus',
                  key: ({ sku }: { sku: string }) => sku,
                  argsFromKeys: (skus: string[]) => ({ skus, tenant: 'west' }),
                },
              } as any,
            }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
    });

    const result = await mesh.execute(
      /* GraphQL */ `
        {
          products {
            sku
            name
            price
          }
        }
      `,
      {},
    );
    expect(result).toEqual({
      data: {
        products: [
          { sku: 's1', name: 'Hammer', price: 100 },
          { sku: 's2', name: 'Saw', price: 100 },
        ],
      },
    });
    expect(lookups).toEqual([{ skus: ['s1', 's2'], tenant: 'west' }]);
    await mesh.destroy();
  });

  it('composes handler-provided merge config whose key is a nested selection set', async () => {
    const catalogSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products: [Product!]!
        }
        type Product {
          sku: String!
          organization: Organization!
        }
        type Organization {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          products: () => [
            { sku: 's1', organization: { id: 'o1' } },
            { sku: 's2', organization: { id: 'o2' } },
          ],
        },
      },
    });
    const lookups: Array<{ orgs: string[]; tenant: string }> = [];
    const pricingSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricesByOrgs(orgs: [ID!]!, tenant: String!): [Product]
        }
        type Product {
          organization: Organization!
          price: Int
        }
        type Organization {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          pricesByOrgs: (_: unknown, args: { orgs: string[]; tenant: string }) => {
            lookups.push(args);
            return args.orgs.map(id => ({ organization: { id }, price: id === 'o1' ? 10 : 20 }));
          },
        },
      },
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'catalog',
          handler: {
            getMeshSource: async () => ({ schema: catalogSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'pricing',
          handler: {
            getMeshSource: async () => ({
              schema: pricingSchema,
              merge: {
                Product: {
                  selectionSet: '{ organization { id } }',
                  fieldName: 'pricesByOrgs',
                  key: ({ organization }: { organization: { id: string } }) => organization.id,
                  argsFromKeys: (orgs: string[]) => ({ orgs, tenant: 'west' }),
                },
              } as any,
            }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
    });

    expect(mesh.schema.extensions?.supergraphSdl).toContain(
      '@join__type(graph: PRICING, key: "organization { id }")',
    );
    const result = await mesh.execute(
      /* GraphQL */ `
        {
          products {
            sku
            price
          }
        }
      `,
      {},
    );
    expect(result).toEqual({
      data: {
        products: [
          { sku: 's1', price: 10 },
          { sku: 's2', price: 20 },
        ],
      },
    });
    expect(lookups).toEqual([{ orgs: ['o1', 'o2'], tenant: 'west' }]);
    await mesh.destroy();
  });

  it('stamps a nested merge key only on sources whose nested fields resolve', async () => {
    const catalogSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products: [Product!]!
        }
        type Product {
          sku: String!
          organization: Organization!
        }
        type Organization {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: {
          products: () => [{ sku: 's1', organization: { id: 'o1', name: 'Acme' } }],
        },
      },
    });
    const pricingSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricesByOrgs(orgs: [ID!]!): [Product]
        }
        type Product {
          organization: Organization!
          price: Int
        }
        type Organization {
          id: ID!
        }
      `,
      resolvers: {
        Query: {
          pricesByOrgs: (_: unknown, { orgs }: { orgs: string[] }) =>
            orgs.map(id => ({ organization: { id }, price: 10 })),
        },
      },
    });
    // Has `organization`, but its Organization type has no `id`: the nested key cannot resolve here.
    const auditSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          auditPing: String
        }
        type Product {
          sku: String!
          organization: Organization
        }
        type Organization {
          name: String
        }
      `,
      resolvers: { Query: { auditPing: () => 'pong' } },
    });
    const sourceFor = (name: string, schema: any, merge?: Record<string, unknown>) => ({
      name,
      handler: {
        getMeshSource: async () => ({ schema, ...(merge ? { merge } : {}) }),
      } as MeshResolvedSource['handler'],
      transforms: [],
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        sourceFor('catalog', catalogSchema),
        sourceFor('pricing', pricingSchema, {
          Product: {
            selectionSet: '{ organization { id } }',
            fieldName: 'pricesByOrgs',
            key: ({ organization }: { organization: { id: string } }) => organization.id,
            argsFromKeys: (orgs: string[]) => ({ orgs }),
          },
        }),
        sourceFor('audit', auditSchema),
      ],
    });

    const supergraphSdl = mesh.schema.extensions?.supergraphSdl as string;
    expect(supergraphSdl).toContain('@join__type(graph: PRICING, key: "organization { id }")');
    expect(supergraphSdl).toContain('@join__type(graph: CATALOG, key: "organization { id }")');
    expect(supergraphSdl).not.toMatch(/@join__type\(graph: AUDIT, key:/);

    const result = await mesh.execute(
      /* GraphQL */ `
        {
          products {
            sku
            price
          }
        }
      `,
      {},
    );
    expect(result).toEqual({ data: { products: [{ sku: 's1', price: 10 }] } });
    await mesh.destroy();
  });

  it('accepts a merger context without typeDefs for a single source', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          hello: String
        }
      `,
    });
    const unified = await merger.getUnifiedSchema({
      rawSources: [
        {
          name: 'solo',
          schema,
          transforms: [],
          contextVariables: [],
          handler: {} as MeshResolvedSource['handler'],
          batch: true,
        } as any,
      ],
    });
    expect('schema' in unified && unified.schema.getQueryType()?.getFields().hello).toBeTruthy();
  });

  it('keeps source directive definitions and schema directives when a single source composes for @resolveTo', async () => {
    const thingsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @sourceTag(options: SourceTagOptions) on FIELD_DEFINITION
        input SourceTagOptions {
          label: SourceTagLabel
        }
        scalar SourceTagLabel
        type Query {
          thingById(id: ID!): Thing
          things: [Thing!]!
        }
        type Thing {
          id: ID!
          parentId: ID
        }
      `,
      resolvers: {
        Query: {
          thingById: (_, { id }: { id: string }) => ({ id, parentId: null }),
          things: () => [{ id: 't1', parentId: 't0' }],
        },
      },
    });
    thingsSchema.extensions = {
      ...thingsSchema.extensions,
      directives: { sourceStamp: { name: 'things' } },
    };

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'things',
          handler: {
            getMeshSource: async () => ({ schema: thingsSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Thing {
            parent: Thing
              @resolveTo(
                sourceName: "things"
                sourceTypeName: "Query"
                sourceFieldName: "thingById"
                sourceArgs: { id: "{root.parentId}" }
              )
          }
        `),
      ],
    });

    const sdl = printSchemaWithDirectives(mesh.schema);
    expect(sdl).toContain('directive @sourceTag');
    expect(sdl).toContain('input SourceTagOptions');
    expect(sdl).toContain('scalar SourceTagLabel');
    expect(sdl).toMatch(/schema @sourceStamp\(name: "things"\)/);
    expect(sdl).toContain('directive @resolveTo');
    expect(validateSchema(mesh.schema)).toHaveLength(0);

    await mesh.destroy();
  });

  it('keeps @resolveTo(pubsubTopic) subscriptions on the backbone when root transforms wrap the schema', async () => {
    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          product(id: ID!): Product
        }
        type Subscription {
          ping: String
        }
        type Product {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          product: (_, { id }: { id: string }) => ({ id, name: `Product ${id}` }),
        },
      },
    });

    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'products',
          handler: {
            getMeshSource: async () => ({ schema: productsSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
      transforms: [
        new RenameRootFields((operation, fieldName) =>
          operation === 'Subscription' && fieldName === 'resolveToProduct'
            ? 'renamedResolveToProduct'
            : fieldName,
        ) as any,
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Subscription {
            resolveToProduct: Product @resolveTo(pubsubTopic: "wrapped_resolve_to_topic")
          }
        `),
      ],
    });

    expect(mesh.schema.getSubscriptionType()!.getFields().renamedResolveToProduct).toBeDefined();
    const iterator = (await mesh.subscribe(
      /* GraphQL */ `
        subscription {
          renamedResolveToProduct {
            id
            name
          }
        }
      `,
      {},
    )) as AsyncIterableIterator<any>;
    const next = iterator.next();
    pubsub.publish('wrapped_resolve_to_topic', { id: 'p1', name: 'Widget' });
    expect((await next).value).toEqual({
      data: { renamedResolveToProduct: { id: 'p1', name: 'Widget' } },
    });
    await iterator.return?.();
    await mesh.destroy();
  });

  describe('bare root rename of a @resolveTo(pubsubTopic) subscription', () => {
    const createProductsSchema = () =>
      makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Subscription {
            ping: String
          }
          type Product {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: {
            product: (_, { id }: { id: string }) => ({ id, name: `Product ${id}` }),
          },
        },
      });
    // Schema-only rename: like the bare rename transform, it rewrites the schema and does not
    // translate request documents.
    const bareSubscriptionRename = (from: string, to: string) =>
      ({
        noWrap: true,
        transformSchema: (schema: any) =>
          mapSchema(schema, {
            [MapperKind.SUBSCRIPTION_ROOT_FIELD]: (fieldConfig, fieldName) =>
              fieldName === from ? [to, fieldConfig] : undefined,
          }),
      }) as any;
    const identityWrappingTransform = { transformSchema: (schema: any) => schema } as any;

    async function expectRenamedSubscriptionToWork(
      transforms: any[],
      topic: string,
      query = /* GraphQL */ `
        subscription {
          renamedResolveToProduct {
            id
            name
          }
        }
      `,
      expectedData: Record<string, unknown> = {
        renamedResolveToProduct: { id: 'p1', name: 'Widget' },
      },
    ) {
      const mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: [
          {
            name: 'products',
            handler: {
              getMeshSource: async () => ({ schema: createProductsSchema() }),
            } as MeshResolvedSource['handler'],
            transforms: [],
          },
        ],
        transforms,
        additionalTypeDefs: [
          parse(/* GraphQL */ `
            extend type Subscription {
              resolveToProduct: Product @resolveTo(pubsubTopic: "${topic}")
            }
          `),
        ],
      });
      expect(mesh.schema.getSubscriptionType()!.getFields().renamedResolveToProduct).toBeDefined();
      const iterator = (await mesh.subscribe(query, {})) as AsyncIterableIterator<any>;
      const next = iterator.next();
      pubsub.publish(topic, { id: 'p1', name: 'Widget' });
      expect((await next).value).toEqual({ data: expectedData });
      await iterator.return?.();
      await mesh.destroy();
    }

    it('reaches the backbone with the original field name when a wrapping transform is also set', async () => {
      await expectRenamedSubscriptionToWork(
        [
          bareSubscriptionRename('resolveToProduct', 'renamedResolveToProduct'),
          identityWrappingTransform,
        ],
        'bare_and_wrapping_topic',
      );
    });

    it('keeps aliases and root fragments working when translating the renamed field', async () => {
      await expectRenamedSubscriptionToWork(
        [
          bareSubscriptionRename('resolveToProduct', 'renamedResolveToProduct'),
          identityWrappingTransform,
        ],
        'bare_fragment_topic',
        /* GraphQL */ `
          subscription {
            ...RootFields
          }
          fragment RootFields on Subscription {
            product: renamedResolveToProduct {
              id
              name
            }
          }
        `,
        { product: { id: 'p1', name: 'Widget' } },
      );
    });

    it('reaches the backbone with the original field name when only a bare rename is set', async () => {
      await expectRenamedSubscriptionToWork(
        [bareSubscriptionRename('resolveToProduct', 'renamedResolveToProduct')],
        'bare_only_topic',
      );
    });
  });

  it('runs @resolveTo(pubsubTopic) via backbone while keeping user subscriptions and @pubsubOperation classic', async () => {
    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@pubsubOperation"])
          @composeDirective(name: "@pubsubOperation")
        directive @pubsubOperation(pubsubTopic: String) on FIELD_DEFINITION
        type Query {
          product(id: ID!): Product
        }
        type Subscription {
          classicPubSub: Product @pubsubOperation(pubsubTopic: "classic_topic")
        }
        type Product {
          id: ID!
          name: String!
        }
      `,
      assumeValidSDL: true,
      resolvers: {
        Query: {
          product: (_, { id }: { id: string }) => ({ id, name: `Product ${id}` }),
        },
      },
    });

    let userSubCalled = false;
    const mesh = await getMesh({
      cache,
      pubsub,
      log,
      merger,
      sources: [
        {
          name: 'products',
          handler: {
            getMeshSource: async () => ({ schema: productsSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Subscription {
            resolveToProduct: Product @resolveTo(pubsubTopic: "resolve_to_topic")
            userCustomSub: String
          }
        `),
      ],
      additionalResolvers: {
        Subscription: {
          userCustomSub: {
            subscribe: async function* () {
              userSubCalled = true;
              yield { userCustomSub: 'from-user-resolver' };
            },
          },
        },
      },
    });

    // 1. @resolveTo(pubsubTopic) runs via the backbone Subscription hop (no classic field.subscribe).
    const subType = mesh.schema.getSubscriptionType()!;
    expect(subType.getFields().resolveToProduct.subscribe).toBeUndefined();
    const resolveToIter = (await mesh.subscribe(
      /* GraphQL */ `
        subscription {
          resolveToProduct {
            id
            name
          }
        }
      `,
      {},
    )) as AsyncIterableIterator<any>;
    const resolveToNext = resolveToIter.next();
    pubsub.publish('resolve_to_topic', { id: 'p1', name: 'Widget' });
    const resolveToEvent = await resolveToNext;
    expect(resolveToEvent.value).toEqual({
      data: { resolveToProduct: { id: 'p1', name: 'Widget' } },
    });
    await resolveToIter.return?.();

    // 2. User-written Subscription additionalResolver stays classic.
    const userIter = (await mesh.subscribe(
      /* GraphQL */ `
        subscription {
          userCustomSub
        }
      `,
      {},
    )) as AsyncIterableIterator<any>;
    const userEvent = await userIter.next();
    expect(userSubCalled).toBe(true);
    expect(userEvent.value).toEqual({ data: { userCustomSub: 'from-user-resolver' } });
    await userIter.return?.();

    // 3. @pubsubOperation stays classic (wired by connect processDirectives).
    expect(typeof subType.getFields().classicPubSub.subscribe).toBe('function');
    const pubsubOpIter = (await mesh.subscribe(
      /* GraphQL */ `
        subscription {
          classicPubSub {
            id
            name
          }
        }
      `,
      {},
    )) as AsyncIterableIterator<any>;
    const pubsubOpNext = pubsubOpIter.next();
    pubsub.publish('classic_topic', { id: 'p2', name: 'ClassicWidget' });
    const pubsubOpEvent = await pubsubOpNext;
    expect(pubsubOpEvent.value).toEqual({
      data: { classicPubSub: { id: 'p2', name: 'ClassicWidget' } },
    });
    await pubsubOpIter.return?.();

    await mesh.destroy();
  });

  describe('aliased bare and stitching merger configs end to end', () => {
    it.each(['bare', '@graphql-mesh/merger-bare'])(
      'runs a multi-source and local-only mesh when config sets merger: %s',
      async mergerSetting => {
        const processedLocal = await processConfig(
          {
            merger: mergerSetting,
            sources: [],
            additionalTypeDefs: /* GraphQL */ `
              type Query {
                greeting: String
              }
            `,
          },
          { dir: baseDir, log },
        );
        expect(processedLocal.merger.name).toBe('federation');
        const localMesh = await getMesh({
          ...processedLocal,
          additionalResolvers: {
            Query: { greeting: () => `hello:${mergerSetting}` },
          },
        });
        expect(
          await localMesh.execute(
            /* GraphQL */ `
              {
                greeting
              }
            `,
            {},
          ),
        ).toEqual({
          data: { greeting: `hello:${mergerSetting}` },
        });
        await localMesh.destroy();

        const sourceA = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              fromA: SharedTag
              ping: String
            }
            type SharedTag {
              id: ID!
              label: String!
            }
          `,
          resolvers: {
            Query: {
              fromA: () => ({ id: '1', label: 'alpha' }),
              ping: () => 'fromA',
            },
          },
        });
        const sourceB = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              fromB: SharedTag
              ping: String
            }
            type SharedTag {
              id: ID!
              label: String!
            }
          `,
          resolvers: {
            Query: {
              fromB: () => ({ id: '2', label: 'beta' }),
              ping: () => 'fromB',
            },
          },
        });
        const processedMulti = await processConfig(
          { merger: mergerSetting, sources: [] },
          { dir: baseDir, log },
        );
        const multiMesh = await getMesh({
          ...processedMulti,
          sources: [
            {
              name: 'A',
              handler: {
                getMeshSource: async () => ({ schema: sourceA }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
            {
              name: 'B',
              handler: {
                getMeshSource: async () => ({ schema: sourceB }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
          ],
        });
        expect(
          await multiMesh.execute(
            /* GraphQL */ `
              {
                fromA {
                  id
                  label
                }
                fromB {
                  id
                  label
                }
                ping
              }
            `,
            {},
          ),
        ).toEqual({
          data: {
            fromA: { id: '1', label: 'alpha' },
            fromB: { id: '2', label: 'beta' },
            ping: 'fromB',
          },
        });
        await multiMesh.destroy();
      },
    );

    it.each(['stitching', '@graphql-mesh/merger-stitching'])(
      'keeps argsFromKeys merge config, duplicate Subscription last-wins, and wrapped @resolveTo subscriptions when config sets merger: %s',
      async mergerSetting => {
        const processed = await processConfig(
          { merger: mergerSetting, sources: [] },
          { dir: baseDir, log },
        );
        expect(processed.merger.name).toBe('federation');

        const lookups: Array<{ skus: string[]; tenant: string }> = [];
        const catalogSchema = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              products: [Product!]!
            }
            type Subscription {
              updated: String
            }
            type Product {
              sku: String!
              name: String!
            }
          `,
          resolvers: {
            Query: { products: () => [{ sku: 's1', name: 'Hammer' }] },
            Subscription: {
              updated: {
                subscribe: async function* () {
                  yield 'fromCatalog';
                },
                resolve: (value: string) => value,
              },
            },
          },
        });
        const pricingSchema = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Query {
              pricesBySkus(skus: [String!]!, tenant: String!): [Product]
            }
            type Subscription {
              updated: String
            }
            type Product {
              sku: String!
              price: Int
            }
          `,
          resolvers: {
            Query: {
              pricesBySkus: (_: unknown, args: { skus: string[]; tenant: string }) => {
                lookups.push(args);
                return args.skus.map(sku => ({ sku, price: args.tenant === 'west' ? 99 : -1 }));
              },
            },
            Subscription: {
              updated: {
                subscribe: async function* () {
                  yield 'fromPricing';
                },
                resolve: (value: string) => value,
              },
            },
          },
        });

        const mesh = await getMesh({
          ...processed,
          pubsub,
          sources: [
            {
              name: 'catalog',
              handler: {
                getMeshSource: async () => ({ schema: catalogSchema }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
            {
              name: 'pricing',
              handler: {
                getMeshSource: async () => ({
                  schema: pricingSchema,
                  merge: {
                    Product: {
                      selectionSet: '{ sku }',
                      fieldName: 'pricesBySkus',
                      key: ({ sku }: { sku: string }) => sku,
                      argsFromKeys: (skus: string[]) => ({ skus, tenant: 'west' }),
                    },
                  } as any,
                }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
          ],
          transforms: [
            new RenameRootFields((operation, fieldName) =>
              operation === 'Subscription' && fieldName === 'productEvents'
                ? 'renamedProductEvents'
                : fieldName,
            ) as any,
          ],
          additionalTypeDefs: [
            parse(/* GraphQL */ `
              extend type Subscription {
                productEvents: Product @resolveTo(pubsubTopic: "stitching_alias_topic")
              }
            `),
          ],
        });

        // 1. Handler merge config with argsFromKeys works.
        expect(
          await mesh.execute(
            /* GraphQL */ `
              {
                products {
                  sku
                  name
                  price
                }
              }
            `,
            {},
          ),
        ).toEqual({
          data: { products: [{ sku: 's1', name: 'Hammer', price: 99 }] },
        });
        expect(lookups).toEqual([{ skus: ['s1'], tenant: 'west' }]);

        // 2. Duplicate Subscription field loads and last source wins.
        const dupIter = (await mesh.subscribe(
          /* GraphQL */ `
            subscription {
              updated
            }
          `,
          {},
        )) as AsyncIterableIterator<any>;
        expect((await dupIter.next()).value).toEqual({ data: { updated: 'fromPricing' } });
        await dupIter.return?.();

        // 3. Wrapped @resolveTo subscription still routes through backbone.
        const evIter = (await mesh.subscribe(
          /* GraphQL */ `
            subscription {
              renamedProductEvents {
                sku
                name
              }
            }
          `,
          {},
        )) as AsyncIterableIterator<any>;
        const nextEv = evIter.next();
        pubsub.publish('stitching_alias_topic', { sku: 's1', name: 'Hammer' });
        expect((await nextEv).value).toEqual({
          data: { renamedProductEvents: { sku: 's1', name: 'Hammer' } },
        });
        await evIter.return?.();

        await mesh.destroy();
      },
    );
  });

  describe('pre-built supergraph artifact and post-compose augmentations', () => {
    const createPair = () => {
      const alphaSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            alpha: String
          }
        `,
        resolvers: { Query: { alpha: () => 'from-alpha' } },
      });
      const betaSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            beta: String
          }
        `,
        resolvers: { Query: { beta: () => 'from-beta' } },
      });
      return [
        {
          name: 'alpha',
          handler: {
            getMeshSource: async () => ({ schema: alphaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'beta',
          handler: {
            getMeshSource: async () => ({ schema: betaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ];
    };

    it('reads a pre-built supergraph artifact in FederationMerger without composing again at runtime', async () => {
      // First build composes at compile time and captures the supergraph artifact SDL.
      const compiled = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: createPair(),
      });
      const artifactSdl = compiled.supergraphSdl;
      expect(typeof artifactSdl).toBe('string');
      expect(artifactSdl).toContain('join__Graph');
      await compiled.destroy();

      // Build sources whose schemas would fail `composeSubgraphs` if runtime composition ran,
      // while still serving `Query.alpha` and `Query.beta` for the pre-built artifact.
      const uncomposableSources = [
        {
          name: 'alpha',
          handler: {
            getMeshSource: async () => ({
              schema: makeExecutableSchema({
                typeDefs: /* GraphQL */ `
                  type Query {
                    alpha: String
                    broken: Colliding
                  }
                  type Colliding {
                    onlyA: String
                  }
                `,
                resolvers: { Query: { alpha: () => 'from-alpha' } },
              }),
            }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'beta',
          handler: {
            getMeshSource: async () => ({
              schema: makeExecutableSchema({
                typeDefs: /* GraphQL */ `
                  type Query {
                    beta: String
                    brokenB: Colliding
                  }
                  type Colliding {
                    onlyB: Int
                  }
                `,
                resolvers: { Query: { beta: () => 'from-beta' } },
              }),
            }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ];

      // Without the artifact, runtime composition runs and rejects the colliding type.
      await expect(
        getMesh({
          cache,
          pubsub,
          log,
          merger,
          sources: uncomposableSources,
        }),
      ).rejects.toThrow(/Failed to compose legacy Mesh sources into a supergraph/);

      // With the pre-built artifact, FederationMerger skips composeSubgraphs and serves queries.
      const artifactMerger = new FederationMerger({
        cache,
        pubsub,
        log,
        store: store.child('ArtifactFederation'),
        supergraphSdl: artifactSdl,
      });
      const runtimeMesh = await getMesh({
        cache,
        pubsub,
        log,
        merger: artifactMerger,
        sources: uncomposableSources,
      });
      expect(runtimeMesh.supergraphSdl).toBe(artifactSdl);
      expect(runtimeMesh.schema.extensions?.supergraphSdl).toBe(artifactSdl);
      expect(
        await runtimeMesh.execute(
          /* GraphQL */ `
            {
              alpha
              beta
            }
          `,
          {},
        ),
      ).toEqual({
        data: { alpha: 'from-alpha', beta: 'from-beta' },
      });
      await runtimeMesh.destroy();
    });

    it('keeps schema.extensions.supergraphSdl for artifacts but clears mesh.supergraphSdl when augmented after compose', async () => {
      const augmented = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: createPair(),
        transforms: [
          new RenameRootFields((operation, fieldName) =>
            operation === 'Query' && fieldName === 'alpha' ? 'renamedAlpha' : fieldName,
          ) as any,
        ],
        additionalTypeDefs: [
          parse(/* GraphQL */ `
            extend type Query {
              extra: String
            }
          `),
        ],
        additionalResolvers: {
          Query: { extra: () => 'from-extra' },
        },
      });
      expect(typeof augmented.schema.extensions?.supergraphSdl).toBe('string');
      expect(augmented.supergraphSdl).toBeUndefined();
      expect((augmented.schema.extensions as any).skipUnderthehoodGateway).toBeUndefined();
      expect((augmented.schema.extensions as any).skipSupergraphPlanning).toBeUndefined();
      expect(
        await augmented.execute(
          /* GraphQL */ `
            {
              renamedAlpha
              beta
              extra
            }
          `,
          {},
        ),
      ).toEqual({
        data: { renamedAlpha: 'from-alpha', beta: 'from-beta', extra: 'from-extra' },
      });
      await augmented.destroy();
    });

    it('disposes initialized handlers when getMesh fails on an invalid artifact and keeps them alive on success', async () => {
      let failedDisposed = false;
      const failingHandler = {
        getMeshSource: async () => ({
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                a: String
              }
            `,
            resolvers: { Query: { a: () => 'a' } },
          }),
        }),
        [DisposableSymbols.asyncDispose]: async () => {
          failedDisposed = true;
        },
      } as unknown as MeshResolvedSource['handler'];

      const badArtifactMerger = new FederationMerger({
        cache,
        pubsub,
        log,
        store: store.child('BadArtifact'),
        supergraphSdl: 'not valid graphql {',
      });

      await expect(
        getMesh({
          cache,
          pubsub,
          log,
          merger: badArtifactMerger,
          sources: [
            { name: 'a', handler: failingHandler, transforms: [] },
            {
              name: 'b',
              handler: {
                getMeshSource: async () => ({
                  schema: makeExecutableSchema({
                    typeDefs: /* GraphQL */ `
                      type Query {
                        b: String
                      }
                    `,
                    resolvers: { Query: { b: () => 'b' } },
                  }),
                }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
          ],
        }),
      ).rejects.toThrow();
      expect(failedDisposed).toBe(true);

      let okDisposed = false;
      const okHandler = {
        getMeshSource: async () => ({
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ok: String
              }
            `,
            resolvers: { Query: { ok: () => 'ok' } },
          }),
        }),
        [DisposableSymbols.asyncDispose]: async () => {
          okDisposed = true;
        },
      } as unknown as MeshResolvedSource['handler'];

      const okMesh = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: [{ name: 'ok', handler: okHandler, transforms: [] }],
      });
      expect(okDisposed).toBe(false);
      await okMesh.destroy();
      expect(okDisposed).toBe(true);
    });

    it('does not stamp a merge key on a source whose matching field takes arguments', async () => {
      const catalogSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            products: [Product!]!
          }
          type Product {
            sku: String!
            name: String!
          }
        `,
        resolvers: { Query: { products: () => [{ sku: 's1', name: 'Hammer' }] } },
      });
      const pricingSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            pricesBySkus(skus: [String!]!): [Product]
          }
          type Product {
            sku: String!
            price: Int
          }
        `,
        resolvers: {
          Query: {
            pricesBySkus: (_: unknown, { skus }: { skus: string[] }) =>
              skus.map(sku => ({ sku, price: 42 })),
          },
        },
      });
      // `Product.sku` takes an argument here: Federation forbids `@key` on fields with arguments.
      const auditSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            auditPing: String
          }
          type Product {
            sku(format: String): String!
          }
        `,
        resolvers: { Query: { auditPing: () => 'ok' } },
      });

      const mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: [
          {
            name: 'catalog',
            handler: {
              getMeshSource: async () => ({ schema: catalogSchema }),
            } as MeshResolvedSource['handler'],
            transforms: [],
          },
          {
            name: 'pricing',
            handler: {
              getMeshSource: async () => ({
                schema: pricingSchema,
                merge: {
                  Product: {
                    selectionSet: '{ sku }',
                    fieldName: 'pricesBySkus',
                    key: ({ sku }: { sku: string }) => sku,
                    argsFromKeys: (skus: string[]) => ({ skus }),
                  },
                } as any,
              }),
            } as MeshResolvedSource['handler'],
            transforms: [],
          },
          {
            name: 'audit',
            handler: {
              getMeshSource: async () => ({ schema: auditSchema }),
            } as MeshResolvedSource['handler'],
            transforms: [],
          },
        ],
      });

      const supergraphSdl = mesh.schema.extensions?.supergraphSdl as string;
      expect(supergraphSdl).toContain('@join__type(graph: CATALOG, key: "sku")');
      expect(supergraphSdl).toContain('@join__type(graph: PRICING, key: "sku")');
      expect(supergraphSdl).not.toMatch(/@join__type\(graph: AUDIT, key:/);
      expect(
        await mesh.execute(
          /* GraphQL */ `
            {
              products {
                sku
                name
                price
              }
            }
          `,
          {},
        ),
      ).toEqual({
        data: { products: [{ sku: 's1', name: 'Hammer', price: 42 }] },
      });
      await mesh.destroy();
    });

    it('translates renamed root Subscription type conditions in inline and named fragments for backbone subscriptions', async () => {
      const productsSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Subscription {
            ping: String
          }
          type Product {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: { product: (_: unknown, { id }: { id: string }) => ({ id, name: id }) },
        },
      });
      const bareRenameSubscriptionType = {
        noWrap: true,
        transformSchema: (schema: any) =>
          mapSchema(schema, {
            [MapperKind.SUBSCRIPTION]: type => renameType(type, 'RootSubscription'),
          }),
      } as any;
      const identityWrap = { transformSchema: (schema: any) => schema } as any;

      for (const [label, transforms] of [
        ['bare-only', [bareRenameSubscriptionType]],
        ['bare-and-wrap', [bareRenameSubscriptionType, identityWrap]],
      ] as const) {
        const localPubsub = new MemPubSub();
        const topic = `renamed_root_type_${label}`;
        const mesh = await getMesh({
          cache,
          pubsub: localPubsub,
          log,
          merger,
          sources: [
            {
              name: 'products',
              handler: {
                getMeshSource: async () => ({ schema: productsSchema }),
              } as MeshResolvedSource['handler'],
              transforms: [],
            },
          ],
          transforms: [...transforms],
          additionalTypeDefs: [
            parse(/* GraphQL */ `
              extend type Subscription {
                resolveToProduct: Product @resolveTo(pubsubTopic: "${topic}")
              }
            `),
          ],
        });
        expect(mesh.schema.getSubscriptionType()?.name).toBe('RootSubscription');

        const inlineIter = (await mesh.subscribe(
          /* GraphQL */ `
            subscription {
              ... on RootSubscription {
                resolveToProduct {
                  id
                  name
                }
              }
            }
          `,
          {},
        )) as AsyncIterableIterator<any>;
        const inlineNext = inlineIter.next();
        localPubsub.publish(topic, { id: 'p1', name: 'Inline' });
        expect((await inlineNext).value).toEqual({
          data: { resolveToProduct: { id: 'p1', name: 'Inline' } },
        });
        await inlineIter.return?.();

        const fragIter = (await mesh.subscribe(
          /* GraphQL */ `
            subscription {
              ...SubFields
            }
            fragment SubFields on RootSubscription {
              resolveToProduct {
                id
                name
              }
            }
          `,
          {},
        )) as AsyncIterableIterator<any>;
        const fragNext = fragIter.next();
        localPubsub.publish(topic, { id: 'p2', name: 'Named' });
        expect((await fragNext).value).toEqual({
          data: { resolveToProduct: { id: 'p2', name: 'Named' } },
        });
        await fragIter.return?.();

        await mesh.destroy();
      }
    });

    it('routes swapped bare-renamed @resolveTo(pubsubTopic) subscription fields to the right backbone topics', async () => {
      const baseSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            ok: String
          }
          type Subscription {
            ping: String
          }
          type EventItem {
            id: ID!
          }
        `,
        resolvers: { Query: { ok: () => 'ok' } },
      });
      const swapTransform = {
        noWrap: true,
        transformSchema: (schema: any) =>
          mapSchema(schema, {
            [MapperKind.SUBSCRIPTION_ROOT_FIELD]: (fieldConfig, fieldName) => {
              if (fieldName === 'subA') return ['subB', fieldConfig];
              if (fieldName === 'subB') return ['subA', fieldConfig];
              return undefined;
            },
          }),
      } as any;

      const mesh = await getMesh({
        cache,
        pubsub,
        log,
        merger,
        sources: [
          {
            name: 'events',
            handler: {
              getMeshSource: async () => ({ schema: baseSchema }),
            } as MeshResolvedSource['handler'],
            transforms: [],
          },
        ],
        transforms: [swapTransform],
        additionalTypeDefs: [
          parse(/* GraphQL */ `
            extend type Subscription {
              subA: EventItem @resolveTo(pubsubTopic: "swap_topic_a")
              subB: EventItem @resolveTo(pubsubTopic: "swap_topic_b")
            }
          `),
        ],
      });

      const subAIter = (await mesh.subscribe(
        /* GraphQL */ `
          subscription {
            subA {
              id
            }
          }
        `,
        {},
      )) as AsyncIterableIterator<any>;
      const subANext = subAIter.next();
      // `subA` in the renamed schema came from `subB` (swap_topic_b) in the backbone.
      pubsub.publish('swap_topic_b', { id: 'from-b' });
      expect((await subANext).value).toEqual({ data: { subA: { id: 'from-b' } } });
      await subAIter.return?.();

      const subBIter = (await mesh.subscribe(
        /* GraphQL */ `
          subscription {
            subB {
              id
            }
          }
        `,
        {},
      )) as AsyncIterableIterator<any>;
      const subBNext = subBIter.next();
      // `subB` in the renamed schema came from `subA` (swap_topic_a) in the backbone.
      pubsub.publish('swap_topic_a', { id: 'from-a' });
      expect((await subBNext).value).toEqual({ data: { subB: { id: 'from-a' } } });
      await subBIter.return?.();

      await mesh.destroy();
    });
  });
});
