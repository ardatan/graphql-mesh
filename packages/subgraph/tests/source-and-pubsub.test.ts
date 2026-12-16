import { execute, parse, subscribe, type GraphQLObjectType } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import {
  getPubSubResolveSource,
  getResolverForPubSubOperation,
  isPubSubEventBag,
} from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { buildSubgraphSchema } from '../src/index.js';
import {
  extractMeshSourceTransforms,
  getApolloConnectorsSourceDirectiveName,
  getMeshSourceDirectiveName,
  schemaHasMeshSourceTransforms,
} from '../src/source-transforms.js';

function linkExtensions(schema: { extensions?: unknown }) {
  return { directives: getDirectiveExtensions(schema as any) || {} };
}

const MESH_SOURCE_DIRECTIVES = /* GraphQL */ `
  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @source(
    name: String!
    type: String
    subgraph: String!
  ) repeatable on FIELD_DEFINITION | OBJECT | INTERFACE | INPUT_OBJECT | ARGUMENT_DEFINITION | INPUT_FIELD_DEFINITION | ENUM_VALUE
`;

const PUBSUB_DIRECTIVES = /* GraphQL */ `
  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @pubsubOperation(
    pubsubTopic: String!
    filterBy: String
    result: String
    selection: String
  ) on FIELD_DEFINITION
  directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
`;

describe('buildSubgraphSchema Mesh @source transforms', () => {
  it('detects Mesh stitching @source and ignores Apollo SCHEMA @source(http:)', async () => {
    const apolloOnly = await buildSubgraphSchema(
      /* GraphQL */ `
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        input SourceHTTP {
          baseURL: String!
        }
        extend schema @source(name: "products", http: { baseURL: "https://example.com" })
        type Query {
          ping: String
        }
      `,
      { skipTransports: true },
    );
    expect(schemaHasMeshSourceTransforms(apolloOnly)).toBe(false);

    const meshStamped = /* GraphQL */ `
      ${MESH_SOURCE_DIRECTIVES}
      extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@source"])

      type Query {
        user: User! @source(name: "my_user", type: "MyUser!", subgraph: "TEST")
      }

      type User @source(name: "MyUser", subgraph: "TEST") {
        id: ID!
      }
    `;
    const { buildSchema } = await import('graphql');
    const raw = buildSchema(meshStamped, { assumeValid: true, assumeValidSDL: true });
    expect(schemaHasMeshSourceTransforms(raw)).toBe(true);
  });

  it('applies Mesh @source reverse-renames so public fields resolve via original resolvers', async () => {
    const typeDefs = /* GraphQL */ `
      ${MESH_SOURCE_DIRECTIVES}
      extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@source"])

      type Query {
        user: User! @source(name: "my_user", type: "MyUser!", subgraph: "TEST")
      }

      type User @source(name: "MyUser", subgraph: "TEST") {
        id: ID! @source(name: "user_id", type: "ID!", subgraph: "TEST")
      }
    `;

    // Resolvers are authored against the public stamped names (as a subgraph host would).
    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: {
            user: () => ({ user_id: 'u1' }),
          },
          User: {
            id: (parent: { user_id?: string; id?: string }) => parent.user_id ?? parent.id,
          },
        },
      },
      { skipTransports: true },
    );

    // Public surface keeps stamped names.
    expect(schema.getType('User')).toBeDefined();
    expect(schema.getType('MyUser')).toBeUndefined();
    expect(schema.getQueryType()!.getFields().user).toBeDefined();
    expect(schema.getQueryType()!.getFields().my_user).toBeUndefined();

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          user {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ user: { id: 'u1' } });

    // Reversing the stamped (unbuilt) schema yields original names + wrap transforms.
    const { buildSchema } = await import('graphql');
    const raw = buildSchema(typeDefs, { assumeValid: true, assumeValidSDL: true });
    const extracted = extractMeshSourceTransforms(raw);
    expect(extracted.transforms.length).toBeGreaterThan(0);
    expect(extracted.schema.getType('MyUser')).toBeDefined();
    expect(extracted.schema.getType('User')).toBeUndefined();
    expect(extracted.schema.getQueryType()!.getFields().my_user).toBeDefined();
  });

  it('does not treat Apollo Connectors @source as Mesh stitching transforms', async () => {
    const typeDefs = /* GraphQL */ `
      directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
      scalar link__Import
      directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
      directive @connect(source: String, http: ConnectHTTP, selection: String!) on FIELD_DEFINITION
      input SourceHTTP {
        baseURL: String!
      }
      input ConnectHTTP {
        GET: String
      }
      extend schema
        @link(url: "https://specs.apollo.dev/connect/v0.2", import: ["@connect", "@source"])
        @source(name: "api", http: { baseURL: "https://example.com" })
      type Query {
        hello: String @connect(source: "api", http: { GET: "/hello" }, selection: "$")
      }
    `;
    const raw = (await import('graphql')).buildSchema(typeDefs, {
      assumeValid: true,
      assumeValidSDL: true,
    });
    expect(schemaHasMeshSourceTransforms(raw)).toBe(false);
    const { transforms } = extractMeshSourceTransforms(raw);
    expect(transforms).toEqual([]);
    expect(getApolloConnectorsSourceDirectiveName(linkExtensions(raw))).toBe('source');
    expect(getMeshSourceDirectiveName(linkExtensions(raw))).toBeUndefined();
  });

  it('supports Mesh @meshSource and Apollo SCHEMA @source together via @link URLs', async () => {
    // Same clash-avoidance Compose uses: Mesh aliases `@source` → `@meshSource`
    // when Connectors own SCHEMA `@source`.
    const typeDefs = /* GraphQL */ `
      directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
      scalar link__Import
      directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
      directive @meshSource(
        name: String!
        type: String
        subgraph: String!
      ) repeatable on FIELD_DEFINITION | OBJECT | INTERFACE | INPUT_OBJECT | ARGUMENT_DEFINITION | INPUT_FIELD_DEFINITION | ENUM_VALUE
      directive @connect(source: String, http: ConnectHTTP, selection: String!) on FIELD_DEFINITION

      input SourceHTTP {
        baseURL: String!
      }
      input ConnectHTTP {
        GET: String
      }

      extend schema
        @link(url: "https://specs.apollo.dev/connect/v0.2", import: ["@connect", "@source"])
        @link(
          url: "https://specs.graphql-mesh.dev/core/v0.1"
          import: [{ name: "@source", as: "@meshSource" }]
        )
        @source(name: "api", http: { baseURL: "https://example.com" })

      type Query {
        user: User! @meshSource(name: "my_user", type: "MyUser!", subgraph: "TEST")
        hello: String @connect(source: "api", http: { GET: "/hello" }, selection: "$")
      }

      type User @meshSource(name: "MyUser", subgraph: "TEST") {
        id: ID! @meshSource(name: "user_id", type: "ID!", subgraph: "TEST")
      }
    `;

    const { buildSchema } = await import('graphql');
    const raw = buildSchema(typeDefs, { assumeValid: true, assumeValidSDL: true });
    expect(getMeshSourceDirectiveName(linkExtensions(raw))).toBe('meshSource');
    expect(getApolloConnectorsSourceDirectiveName(linkExtensions(raw))).toBe('source');
    expect(schemaHasMeshSourceTransforms(raw)).toBe(true);

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: {
            user: () => ({ user_id: 'u1' }),
            hello: () => 'world',
          },
          User: {
            id: (parent: { user_id?: string; id?: string }) => parent.user_id ?? parent.id,
          },
        },
      },
      { skipTransports: true },
    );

    expect(schema.getType('User')).toBeDefined();
    expect(schema.getType('MyUser')).toBeUndefined();

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          user {
            id
          }
          hello
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ user: { id: 'u1' }, hello: 'world' });

    // Apollo SCHEMA `@source(http:)` stays on the schema for Connectors.
    const schemaDirs = getDirectiveExtensions(schema);
    expect(schemaDirs?.source?.some((s: { http?: unknown }) => s?.http != null)).toBe(true);
  });
});

describe('buildSubgraphSchema pubsub option', () => {
  const makePubSubTypeDefs = (linkUrl: string) => /* GraphQL */ `
    ${PUBSUB_DIRECTIVES}
    extend schema
      @link(
        url: "${linkUrl}"
        import: ["@pubsubOperation", "@pubsubPublish"]
      )

    type Query {
      hello: String!
    }

    type Mutation {
      createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "new_product")
    }

    type Subscription {
      newProduct: Product! @pubsubOperation(pubsubTopic: "new_product")
    }

    type Product {
      id: ID!
      name: String!
    }
  `;
  const typeDefs = makePubSubTypeDefs('https://specs.graphql-mesh.dev/pubsub/v0.1');

  it('no-ops @pubsubOperation / @pubsubPublish when pubsub is omitted', async () => {
    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { name }) => ({ id: '1', name }),
          },
        },
      },
      { skipTransports: true },
    );

    const subscriptionType = schema.getSubscriptionType() as GraphQLObjectType;
    const newProduct = subscriptionType.getFields().newProduct;
    expect(newProduct.subscribe).toBeUndefined();

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Desk") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      createProduct: { id: '1', name: 'Desk' },
    });
  });

  it('wires @pubsubPublish and @pubsubOperation when pubsub is provided', async () => {
    await using pubsub = new MemPubSub();
    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { name }) => ({ id: '9', name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subscriptionType = schema.getSubscriptionType() as GraphQLObjectType;
    expect(subscriptionType.getFields().newProduct.subscribe).toBeDefined();

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            name
          }
        }
      `),
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();

    // Let the subscriber attach before publishing.
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Lamp") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      createProduct: { id: '9', name: 'Lamp' },
    });

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      newProduct: { id: '9', name: 'Lamp' },
    });
  }, 15_000);

  it('rejects @pubsubPublish / @pubsubOperation without pubsubTopic', async () => {
    await using pubsub = new MemPubSub();
    const missingTopic = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(name: String!): Product! @pubsubPublish
      }

      type Subscription {
        newProduct: Product! @pubsubOperation
      }

      type Product {
        id: ID!
        name: String!
      }
    `;
    expect(() =>
      buildSubgraphSchema(
        {
          typeDefs: missingTopic,
          resolvers: {
            Query: { hello: () => 'world' },
            Mutation: {
              createProduct: (_r, { name }) => ({ id: '1', name }),
            },
          },
        },
        { skipTransports: true, pubsub },
      ),
    ).toThrow(/pubsubTopic.*required type "String!" was not provided/);
  });

  it('rejects core/v0.1 links importing @pubsubOperation or @pubsubPublish', async () => {
    await using pubsub = new MemPubSub();
    expect(() =>
      buildSubgraphSchema(
        {
          typeDefs: makePubSubTypeDefs('https://specs.graphql-mesh.dev/core/v0.1'),
          resolvers: {
            Query: { hello: () => 'world' },
            Mutation: {
              createProduct: (_r, { name }) => ({ id: '10', name }),
            },
          },
        },
        { skipTransports: true, pubsub },
      ),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });

  it('supports selection and pubsubTopic interpolation on publish and subscribe', async () => {
    await using pubsub = new MemPubSub();
    const typeDefsWithSelection = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        updateProduct(id: ID!, name: String!): Product!
          @pubsubPublish(
            pubsubTopic: "product_updated.{$args.id}"
            selection: "id title: name matchedArg: $args.id"
          )
      }

      type Subscription {
        productUpdated(id: ID!): ProductPayload!
          @pubsubOperation(
            pubsubTopic: "product_updated.{$args.id}"
            selection: "id title matchedArg"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductPayload {
        id: ID!
        title: String!
        matchedArg: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefsWithSelection,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            updateProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productUpdated(id: "42") {
            id
            title
            matchedArg
          }
        }
      `),
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          updateProduct(id: "42", name: "Lamp") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      updateProduct: { id: '42', name: 'Lamp' },
    });

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      productUpdated: { id: '42', title: 'Lamp', matchedArg: '42' },
    });
  }, 15_000);

  it('binds $this to GraphQL parent on publish selection, not the field result', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        wrap: Wrapper!
      }

      type Wrapper {
        updateProduct(id: ID!, name: String!): Product!
          @pubsubPublish(
            pubsubTopic: "nested_product.{$args.id}"
            selection: "id title: name parentKey: $this.key matchedArg: $args.id"
          )
      }

      type Subscription {
        nestedProduct(id: ID!): NestedPayload!
          @pubsubOperation(
            pubsubTopic: "nested_product.{$args.id}"
            selection: "id title parentKey matchedArg"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type NestedPayload {
        id: ID!
        title: String!
        parentKey: String
        matchedArg: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            wrap: () => ({ key: 'parent-1' }),
          },
          Wrapper: {
            updateProduct: (_parent, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          nestedProduct(id: "7") {
            id
            title
            parentKey
            matchedArg
          }
        }
      `),
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          wrap {
            updateProduct(id: "7", name: "Chair") {
              id
              name
            }
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      wrap: { updateProduct: { id: '7', name: 'Chair' } },
    });

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      nestedProduct: {
        id: '7',
        title: 'Chair',
        parentKey: 'parent-1',
        matchedArg: '7',
      },
    });
  }, 15_000);

  it('binds $this on object-field @pubsubOperation resolve to the GraphQL parent', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])

      type Query {
        wrap: Wrapper!
      }

      type Wrapper {
        key: String!
        echo: EchoPayload!
          @pubsubOperation(
            pubsubTopic: "unused_object_field_topic"
            selection: "parentKey: $this.key"
          )
      }

      type EchoPayload {
        parentKey: String
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: {
            // Marker property names must not be mistaken for a subscribe envelope.
            wrap: () => ({
              key: 'outer',
              __meshPubSubParent: {},
              __meshPubSubPayload: { key: 'inner' },
            }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          wrap {
            key
            echo {
              parentKey
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      wrap: { key: 'outer', echo: { parentKey: 'outer' } },
    });
  }, 15_000);

  it('keeps the raw bus event as info.rootValue for child resolvers', async () => {
    await using pubsub = new MemPubSub();
    const seenRootValues: unknown[] = [];
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "rootvalue_product")
      }

      type Subscription {
        productWithMeta: Product! @pubsubOperation(pubsubTopic: "rootvalue_product")
      }

      type Product {
        id: ID!
        name: String!
        metaFromRoot: String
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => {
              const event: Record<string, unknown> = { id, name };
              Object.defineProperty(event, 'source', {
                value: 'bus',
                enumerable: false,
                configurable: true,
              });
              return event;
            },
          },
          Product: {
            metaFromRoot: (_parent, _args, _ctx, info) => {
              seenRootValues.push(info.rootValue);
              const root = info.rootValue as { source?: string } | null;
              return root?.source ?? null;
            },
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productWithMeta {
            id
            name
            metaFromRoot
          }
        }
      `),
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "3", name: "RootLamp") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      productWithMeta: { id: '3', name: 'RootLamp', metaFromRoot: 'bus' },
    });
    expect(seenRootValues).toHaveLength(1);
    const root = seenRootValues[0] as { id?: string; name?: string; source?: string };
    // Delivery view keeps the bus object as prototype (non-enumerable metadata intact).
    expect(root.id).toBe('3');
    expect(root.name).toBe('RootLamp');
    expect(root.source).toBe('bus');
    expect(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(root), 'source')?.enumerable).toBe(
      false,
    );
  }, 15_000);

  it('preserves class-instance events so private-field getters keep working', async () => {
    await using pubsub = new MemPubSub();
    class ProductEvent {
      #id: string;
      #name: string;
      constructor(id: string, name: string) {
        this.#id = id;
        this.#name = name;
      }
      get id() {
        return this.#id;
      }
      get name() {
        return this.#name;
      }
    }
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])

      type Query {
        hello: String!
      }

      type Subscription {
        productEvent: Product! @pubsubOperation(pubsubTopic: "class_product")
      }

      type Product {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productEvent {
            id
            name
          }
        }
      `),
    });
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('class_product', new ProductEvent('8', 'PrivateLamp'));
    const next = await nextPromise;
    expect(next.value.errors).toBeUndefined();
    expect(next.value.data).toEqual({
      productEvent: { id: '8', name: 'PrivateLamp' },
    });
  }, 15_000);

  it('ignores spoofed Symbol.for envelope markers on bus events', async () => {
    await using pubsub = new MemPubSub();
    const spoofBrand = Symbol.for('@graphql-mesh/utils.pubsubEventBag');
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product! @pubsubPublish(pubsubTopic: "spoof_product")
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "spoof_product"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productWithTenant {
            id
            name
            tenantId
          }
        }
      `),
      rootValue: { tenantId: 'tenant-real' },
    });
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    await pubsub.publish('spoof_product', {
      [spoofBrand]: true,
      parent: { tenantId: 'tenant-spoof' },
      payload: { id: 'spoof-id', name: 'SpoofLamp' },
      id: '12',
      name: 'RealLamp',
    });

    const next = await nextPromise;
    expect(next.value.errors).toBeUndefined();
    expect(next.value.data).toEqual({
      productWithTenant: { id: '12', name: 'RealLamp', tenantId: 'tenant-real' },
    });
    expect(isPubSubEventBag(next.value.data.productWithTenant)).toBe(false);
  }, 15_000);

  it('unwraps a republished module-created bag so the receiver keeps its own parent', async () => {
    await using pubsub = new MemPubSub();
    const resolver = getResolverForPubSubOperation({
      pubsubTopic: 'bag_republish',
      pubsub,
    });
    const senderOp = { kind: 'OperationDefinition' };
    const receiverOp = { kind: 'OperationDefinition' };
    const senderCtx = { pubsub };
    const receiverCtx = { pubsub };

    const senderIter = await resolver.subscribe(
      { tenantId: 'sender' },
      {},
      senderCtx as any,
      { operation: senderOp } as any,
    );
    const senderNext = senderIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('bag_republish', 'payload-1');
    const senderDelivery = await senderNext;
    expect(senderDelivery.done).toBe(false);
    expect(isPubSubEventBag(senderDelivery.value)).toBe(true);
    expect(
      getPubSubResolveSource(senderDelivery.value, senderCtx, { operation: senderOp } as any),
    ).toEqual({
      payload: 'payload-1',
      thisValue: { tenantId: 'sender' },
      topicRoot: 'payload-1',
    });

    // Subscribe a second listener, then republish the genuine bag (object identity preserved).
    const receiverIter = await resolver.subscribe(
      { tenantId: 'receiver' },
      {},
      receiverCtx as any,
      { operation: receiverOp } as any,
    );
    const receiverNext = receiverIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('bag_republish', senderDelivery.value);
    const [receiverDelivery] = await Promise.all([receiverNext, senderIter.next()]);
    expect(receiverDelivery.done).toBe(false);
    const split = getPubSubResolveSource(receiverDelivery.value, receiverCtx, {
      operation: receiverOp,
    } as any);
    expect(split.payload).toBe('payload-1');
    expect(split.thisValue).toEqual({ tenantId: 'receiver' });
    expect(split.topicRoot).toBe('payload-1');
  }, 15_000);

  it('keeps distinct $this for shared contextValue and the same object event', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "shared_ctx_product")
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "shared_ctx_product"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const sharedContext = { pubsub };
    const document = parse(/* GraphQL */ `
      subscription {
        productWithTenant {
          id
          name
          tenantId
        }
      }
    `);

    const subA = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-A' },
      contextValue: sharedContext,
    });
    const subB = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-B' },
      contextValue: sharedContext,
    });
    const iterA = (subA as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const iterB = (subB as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextA = iterA.next();
    const nextB = iterB.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "21", name: "SharedCtx") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const [a, b] = await Promise.all([nextA, nextB]);
    expect(a.value.data).toEqual({
      productWithTenant: { id: '21', name: 'SharedCtx', tenantId: 'tenant-A' },
    });
    expect(b.value.data).toEqual({
      productWithTenant: { id: '21', name: 'SharedCtx', tenantId: 'tenant-B' },
    });
  }, 15_000);

  it('keeps distinct $this when reusing one parsed document without contextValue', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "reused_doc_product")
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "reused_doc_product"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const document = parse(/* GraphQL */ `
      subscription {
        productWithTenant {
          id
          name
          tenantId
        }
      }
    `);

    const subA = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-A' },
    });
    const subB = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-B' },
    });
    const iterA = (subA as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const iterB = (subB as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextA = iterA.next();
    const nextB = iterB.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "22", name: "ReusedDoc") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const [a, b] = await Promise.all([nextA, nextB]);
    expect(a.value.data).toEqual({
      productWithTenant: { id: '22', name: 'ReusedDoc', tenantId: 'tenant-A' },
    });
    expect(b.value.data).toEqual({
      productWithTenant: { id: '22', name: 'ReusedDoc', tenantId: 'tenant-B' },
    });
  }, 15_000);

  it('preserves edits when a plain-object delivery view is republished', async () => {
    await using pubsub = new MemPubSub();
    const resolver = getResolverForPubSubOperation({
      pubsubTopic: 'edit_republish',
      pubsub,
      filterBy: "root.secret !== 'redacted'",
    });
    const senderOp = { kind: 'OperationDefinition' };
    const receiverOp = { kind: 'OperationDefinition' };
    const senderCtx = { pubsub };
    const receiverCtx = { pubsub };

    const senderIter = await resolver.subscribe(
      { tenantId: 'sender' },
      {},
      senderCtx as any,
      { operation: senderOp } as any,
    );
    const senderNext = senderIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('edit_republish', { id: '1', secret: 'top' });
    const senderDelivery = await senderNext;
    expect(senderDelivery.done).toBe(false);
    // Redact on the delivery view (own property), then republish that same object.
    (senderDelivery.value as { secret: string }).secret = 'redacted';

    const receiverIter = await resolver.subscribe(
      { tenantId: 'receiver' },
      {},
      receiverCtx as any,
      { operation: receiverOp } as any,
    );
    const receiverNext = receiverIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('edit_republish', senderDelivery.value);
    // filterBy should see the redacted view and skip; wait briefly then prove no delivery.
    const raced = await Promise.race([
      receiverNext.then(v => ({ delivered: v })),
      new Promise<{ timeout: true }>(resolve => setTimeout(() => resolve({ timeout: true }), 50)),
    ]);
    expect(raced).toEqual({ timeout: true });
  }, 15_000);

  it('does not evaluate unused getters while wrapping a plain-object delivery', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])

      type Query {
        hello: String!
      }

      type Subscription {
        productEvent: Product! @pubsubOperation(pubsubTopic: "getter_product")
      }

      type Product {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productEvent {
            id
            name
          }
        }
      `),
    });
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const event: Record<string, unknown> = { id: '40', name: 'Safe' };
    Object.defineProperty(event, 'unusedBoom', {
      enumerable: true,
      get() {
        throw new Error('getter should not run during delivery wrap');
      },
    });
    await pubsub.publish('getter_product', event);
    const next = await nextPromise;
    expect(next.value.errors).toBeUndefined();
    expect(next.value.data).toEqual({
      productEvent: { id: '40', name: 'Safe' },
    });
  }, 15_000);

  it('keeps concurrent class-instance $this parents distinct for a shared event', async () => {
    await using pubsub = new MemPubSub();
    class ProductEvent {
      #id: string;
      #name: string;
      constructor(id: string, name: string) {
        this.#id = id;
        this.#name = name;
      }
      get id() {
        return this.#id;
      }
      get name() {
        return this.#name;
      }
    }
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "class_shared"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
        },
      },
      { skipTransports: true, pubsub },
    );

    const sharedContext = {};
    const document = parse(/* GraphQL */ `
      subscription {
        productWithTenant {
          id
          name
          tenantId
        }
      }
    `);
    const subA = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-A' },
      contextValue: sharedContext,
    });
    const subB = await subscribe({
      schema,
      document,
      rootValue: { tenantId: 'tenant-B' },
      contextValue: sharedContext,
    });
    const iterA = (subA as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const iterB = (subB as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextA = iterA.next();
    const nextB = iterB.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const sharedEvent = new ProductEvent('41', 'ClassShared');
    await pubsub.publish('class_shared', sharedEvent);
    const [a, b] = await Promise.all([nextA, nextB]);
    expect(a.value.data).toEqual({
      productWithTenant: { id: '41', name: 'ClassShared', tenantId: 'tenant-A' },
    });
    expect(b.value.data).toEqual({
      productWithTenant: { id: '41', name: 'ClassShared', tenantId: 'tenant-B' },
    });
  }, 15_000);

  it('does not overwrite a live class-instance parent when a later subscribe fails', async () => {
    await using pubsub = new MemPubSub();
    class ProductEvent {
      #id: string;
      constructor(id: string) {
        this.#id = id;
      }
      get id() {
        return this.#id;
      }
    }
    const live = getResolverForPubSubOperation({
      pubsubTopic: 'live_parent',
      pubsub,
    });
    const broken = getResolverForPubSubOperation({
      pubsubTopic: 'live_parent',
      pubsub: {
        subscribe() {
          throw new Error('adapter refused');
        },
      } as any,
    });
    // No context.pubsub so each resolver uses its opts.pubsub (live vs refused).
    const sharedCtx = {};
    const sharedOp = { kind: 'OperationDefinition' };

    const liveIter = await live.subscribe(
      { tenantId: 'live' },
      {},
      sharedCtx as any,
      { operation: sharedOp } as any,
    );
    expect(() =>
      broken.subscribe(
        { tenantId: 'broken' },
        {},
        sharedCtx as any,
        {
          operation: sharedOp,
        } as any,
      ),
    ).toThrow(/adapter refused/);

    const liveNext = liveIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('live_parent', new ProductEvent('30'));
    const delivery = await liveNext;
    expect(
      getPubSubResolveSource(delivery.value, sharedCtx, { operation: sharedOp } as any),
    ).toEqual({
      payload: delivery.value,
      thisValue: { tenantId: 'live' },
      topicRoot: delivery.value,
    });
  }, 15_000);

  it('applies filterBy to the payload of a republished bag', async () => {
    await using pubsub = new MemPubSub();
    const resolver = getResolverForPubSubOperation({
      pubsubTopic: 'bag_filter',
      pubsub,
      filterBy: "root === 'keep-me'",
    });
    const senderOp = { kind: 'OperationDefinition' };
    const receiverOp = { kind: 'OperationDefinition' };
    const senderCtx = { pubsub };
    const receiverCtx = { pubsub };

    const senderIter = await resolver.subscribe(
      { tenantId: 'sender' },
      {},
      senderCtx as any,
      { operation: senderOp } as any,
    );
    const senderNext = senderIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('bag_filter', 'keep-me');
    const senderDelivery = await senderNext;
    expect(isPubSubEventBag(senderDelivery.value)).toBe(true);

    const receiverIter = await resolver.subscribe(
      { tenantId: 'receiver' },
      {},
      receiverCtx as any,
      { operation: receiverOp } as any,
    );
    const receiverNext = receiverIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));
    await pubsub.publish('bag_filter', senderDelivery.value);
    const [receiverDelivery] = await Promise.all([receiverNext, senderIter.next()]);
    expect(receiverDelivery.done).toBe(false);
    expect(
      getPubSubResolveSource(receiverDelivery.value, receiverCtx, {
        operation: receiverOp,
      } as any),
    ).toEqual({
      payload: 'keep-me',
      thisValue: { tenantId: 'receiver' },
      topicRoot: 'keep-me',
    });
  }, 15_000);

  it('shares subscribe parent between operation and publish when contextValue is missing', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product! @pubsubPublish(pubsubTopic: "no_ctx_source")
      }

      type Subscription {
        relayWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "no_ctx_source"
            selection: "id name tenantId: $this.tenantId"
          )
          @pubsubPublish(
            pubsubTopic: "no_ctx_relayed"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const relayedIter = pubsub.subscribe('no_ctx_relayed')[Symbol.asyncIterator]();
    const relayedNext = relayedIter.next();

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          relayWithTenant {
            id
            name
            tenantId
          }
        }
      `),
      rootValue: { tenantId: 'tenant-A' },
      // No contextValue: parent must stay readable for both operation and publish.
    });
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "7", name: "NoCtx") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const next = await nextPromise;
    expect(next.value.errors).toBeUndefined();
    expect(next.value.data).toEqual({
      relayWithTenant: { id: '7', name: 'NoCtx', tenantId: 'tenant-A' },
    });

    const relayed = await relayedNext;
    expect(relayed.done).toBe(false);
    expect(relayed.value).toEqual({ id: '7', name: 'NoCtx', tenantId: 'tenant-A' });
  }, 15_000);

  it('keeps concurrent subscription $this parents distinct for the same event object', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "shared_product")
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "shared_product"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subA = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productWithTenant {
            id
            name
            tenantId
          }
        }
      `),
      rootValue: { tenantId: 'tenant-A' },
    });
    const subB = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productWithTenant {
            id
            name
            tenantId
          }
        }
      `),
      rootValue: { tenantId: 'tenant-B' },
    });
    const iterA = (subA as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const iterB = (subB as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextA = iterA.next();
    const nextB = iterB.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "5", name: "Shared") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const [a, b] = await Promise.all([nextA, nextB]);
    expect(a.value.data).toEqual({
      productWithTenant: { id: '5', name: 'Shared', tenantId: 'tenant-A' },
    });
    expect(b.value.data).toEqual({
      productWithTenant: { id: '5', name: 'Shared', tenantId: 'tenant-B' },
    });
  }, 15_000);

  it('nested object-field $this uses the immediate event parent, not the setup root', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "nested_this_product")
      }

      type Subscription {
        productEvent: Product! @pubsubOperation(pubsubTopic: "nested_this_product")
      }

      type Product {
        id: ID!
        name: String!
        echoId: ID @pubsubOperation(pubsubTopic: "unused_nested_topic", selection: "$this.id")
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productEvent {
            id
            name
            echoId
          }
        }
      `),
      rootValue: { tenantId: 'setup-only' },
    });
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "11", name: "Nested") {
            id
            name
          }
        }
      `),
    });

    const next = await nextPromise;
    expect(next.value.errors).toBeUndefined();
    expect(next.value.data).toEqual({
      productEvent: { id: '11', name: 'Nested', echoId: '11' },
    });
  }, 15_000);

  it('subscribe+republish topic routing uses the raw bus event, not the envelope', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(id: ID!, name: String!): Product!
          @pubsubPublish(pubsubTopic: "source_product")
      }

      type Subscription {
        relayProduct: Product!
          @pubsubOperation(pubsubTopic: "source_product")
          @pubsubPublish(pubsubTopic: "relayed.{root.id}")
      }

      type Product {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { id, name }) => ({ id, name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const downstream = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          relayProduct {
            id
            name
          }
        }
      `),
    });
    expect(Symbol.asyncIterator in Object(downstream)).toBe(true);
    // Listen on the interpolated republish topic before triggering the source event.
    const relayedIter = pubsub.subscribe('relayed.9')[Symbol.asyncIterator]();
    const relayedNext = relayedIter.next();

    const subIter = (downstream as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const subNext = subIter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(id: "9", name: "RelayLamp") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();

    const subResult = await subNext;
    expect(subResult.done).toBe(false);
    expect(subResult.value.data).toEqual({
      relayProduct: { id: '9', name: 'RelayLamp' },
    });

    const relayed = await relayedNext;
    expect(relayed.done).toBe(false);
    expect(relayed.value).toEqual({ id: '9', name: 'RelayLamp' });
  }, 15_000);

  it('binds $this on subscribe selection to the operation rootValue, not the bus payload', async () => {
    await using pubsub = new MemPubSub();
    const typeDefs = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_with_tenant")
      }

      type Subscription {
        productWithTenant: ProductWithTenant!
          @pubsubOperation(
            pubsubTopic: "product_with_tenant"
            selection: "id name tenantId: $this.tenantId"
          )
      }

      type Product {
        id: ID!
        name: String!
      }

      type ProductWithTenant {
        id: ID!
        name: String!
        tenantId: ID
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { name }) => ({ id: '9', name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          productWithTenant {
            id
            name
            tenantId
          }
        }
      `),
      rootValue: { tenantId: 'tenant-42' },
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Desk") {
            id
            name
          }
        }
      `),
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      createProduct: { id: '9', name: 'Desk' },
    });

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      productWithTenant: { id: '9', name: 'Desk', tenantId: 'tenant-42' },
    });
  }, 15_000);

  it('normalizes whole-string header topic lists to string keys', async () => {
    await using pubsub = new MemPubSub();
    const typeDefsWithHeaderTopic = /* GraphQL */ `
      ${PUBSUB_DIRECTIVES}
      extend schema
        @link(
          url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
          import: ["@pubsubOperation", "@pubsubPublish"]
        )

      type Query {
        hello: String!
      }

      type Mutation {
        createProduct(name: String!): Product!
          @pubsubPublish(pubsubTopic: "{$request.headers.x-tenant}")
      }

      type Subscription {
        newProduct: Product! @pubsubOperation(pubsubTopic: "{$request.headers.x-tenant}")
      }

      type Product {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefsWithHeaderTopic,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: {
            createProduct: (_r, { name }) => ({ id: '3', name }),
          },
        },
      },
      { skipTransports: true, pubsub },
    );

    const request = {
      headers: {
        get(name: string) {
          return name.toLowerCase() === 'x-tenant' ? 'acme' : null;
        },
      },
    };

    const subResult = await subscribe({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            name
          }
        }
      `),
      contextValue: { request },
    });
    expect(Symbol.asyncIterator in Object(subResult)).toBe(true);
    const iter = (subResult as AsyncIterableIterator<any>)[Symbol.asyncIterator]();
    const nextPromise = iter.next();
    await new Promise(resolve => setTimeout(resolve, 20));

    const mutation = await execute({
      schema,
      document: parse(/* GraphQL */ `
        mutation {
          createProduct(name: "Sofa") {
            id
            name
          }
        }
      `),
      contextValue: { request },
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      createProduct: { id: '3', name: 'Sofa' },
    });

    const next = await nextPromise;
    expect(next.done).toBe(false);
    expect(next.value.data).toEqual({
      newProduct: { id: '3', name: 'Sofa' },
    });
  }, 15_000);
});
