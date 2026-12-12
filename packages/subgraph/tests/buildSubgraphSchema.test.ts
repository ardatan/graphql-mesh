import { buildSchema, execute, parse, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '../src/index.js';

const FEDERATION_AND_LOOKUP_DIRECTIVES = /* GraphQL */ `
  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
  directive @shareable on FIELD_DEFINITION | OBJECT
  directive @lookup on FIELD_DEFINITION
  directive @is(field: String!) on ARGUMENT_DEFINITION
  directive @internal on FIELD_DEFINITION | ARGUMENT_DEFINITION | INPUT_FIELD_DEFINITION
`;

const CONNECT_DIRECTIVES = /* GraphQL */ `
  directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: String!
    entity: Boolean
  ) repeatable on FIELD_DEFINITION | OBJECT

  input ConnectHTTP {
    GET: String
    POST: String
    headers: [HTTPHeaderMapping!]
    body: String
    queryParams: String
  }

  input SourceHTTP {
    baseURL: String!
    headers: [HTTPHeaderMapping!]
  }

  input HTTPHeaderMapping {
    name: String!
    value: String
    from: String
  }
`;

describe('buildSubgraphSchema', () => {
  it('accepts hand-written SDL and wires @lookup / @is into _entities', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}

      extend schema
        @link(
          url: "https://graphql.github.io/graphql-federation-spec/draft"
          import: ["@lookup", "@is", "@internal"]
        )
        @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])

      type Query {
        product(sku: ID! @is(field: "id")): Product @lookup
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefs,
        resolvers: {
          Query: {
            product: (_root, { sku }) => ({ id: sku, name: `Product ${sku}` }),
          },
        },
      },
      { skipTransports: true },
    );

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'Product', id: 'abc' }],
      },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ id: 'abc', name: 'Product abc' }],
    });
  });

  it('exposes _service { sdl } and omits @internal fields from printed SDL', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}

      type Query {
        hello: String!
        secret: String @internal
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefs,
        resolvers: {
          Query: {
            hello: () => 'world',
            secret: () => 'nope',
          },
        },
      },
      { skipTransports: true },
    );

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          _service {
            sdl
          }
          hello
          secret
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toMatchObject({
      hello: 'world',
      secret: 'nope',
    });
    const sdl = (result.data as any)._service.sdl as string;
    expect(sdl).toContain('hello');
    expect(sdl).not.toContain('secret');
    expect(sdl).not.toContain('_entities');
    expect(sdl).not.toContain('_service');
  });

  it('omits Mesh @transport / draft @lookup from Federation-facing _service SDL', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      directive @transport(subgraph: String, kind: String, location: String) repeatable on SCHEMA

      extend schema
        @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
        @link(
          url: "https://graphql.github.io/graphql-federation-spec/draft"
          import: ["@lookup", "@is"]
        )
        @transport(subgraph: "products", kind: "http", location: "http://example.com")

      type Query {
        product(id: ID! @is(field: "id")): Product @lookup
        catalog: String!
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefs,
        resolvers: {
          Query: {
            product: (_: unknown, { id }: { id: string }) => ({ id, name: `P-${id}` }),
            catalog: () => 'ok',
          },
        },
      },
      { skipTransports: true },
    );

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          _service {
            sdl
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const sdl = (result.data as any)._service.sdl as string;
    expect(sdl).toContain('catalog');
    expect(sdl).toContain('@key');
    expect(sdl).not.toMatch(/@transport/);
    expect(sdl).not.toMatch(/specs\.graphql-mesh\.dev/);
    expect(sdl).not.toMatch(/graphql-federation-spec\/draft/);
    expect(sdl).not.toMatch(/@lookup/);
    // `@lookup` Query entry is wired to `_entities`; omit from Rover SDL.
    expect(sdl).not.toMatch(/product\(/);
  });

  it('accepts generated-style Connectors SDL and executes @connect via transport', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      ${CONNECT_DIRECTIVES}

      extend schema
        @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
        @link(url: "https://specs.apollo.dev/connect/v0.2", import: ["@connect", "@source"])
        @source(name: "products", http: { baseURL: "https://example.com" })

      type Query {
        product(id: ID!): Product
          @connect(
            source: "products"
            http: { GET: "/products/{$args.id}" }
            selection: "id name"
            entity: true
          )
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String!
      }
    `;

    const fetchImpl = (async (url: string) => {
      expect(String(url)).toBe('https://example.com/products/42');
      return new Response(JSON.stringify({ id: '42', name: 'Widget' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as any;

    const schema = await buildSubgraphSchema(typeDefs, {
      fetch: fetchImpl,
    });

    const productResult = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          product(id: "42") {
            id
            name
          }
        }
      `),
    });
    expect(productResult.errors).toBeUndefined();
    expect(productResult.data).toEqual({
      product: { id: '42', name: 'Widget' },
    });

    const entitiesResult = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'Product', id: '42' }],
      },
    });
    expect(entitiesResult.errors).toBeUndefined();
    expect(entitiesResult.data).toEqual({
      _entities: [{ id: '42', name: 'Widget' }],
    });
  });

  it('accepts an existing GraphQLSchema (generate-then-edit path)', async () => {
    const schemaIn: GraphQLSchema = buildSchema(/* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      type Query {
        ping: String!
      }
    `);

    const schema = await buildSubgraphSchema(
      {
        typeDefs: schemaIn,
        resolvers: {
          Query: {
            ping: () => 'pong',
          },
        },
      },
      { skipTransports: true },
    );

    const result = await execute({
      schema,
      document: parse(`{ ping _service { sdl } }`),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toMatchObject({ ping: 'pong' });
  });

  it('skips list-returning @lookup fields (Mesh @merge territory)', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}

      type Query {
        products(ids: [ID!]!): [Product!]! @lookup
      }

      type Product @key(fields: "id") {
        id: ID!
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs: typeDefs,
        resolvers: {
          Query: {
            products: () => [{ id: '1' }],
          },
        },
      },
      { skipTransports: true },
    );

    // List `@lookup` must not wire resolveReference; `@key` still installs `_entities`
    // (representation pass-through) for Federation entity types.
    const product = schema.getType('Product') as any;
    expect(product.extensions?.apollo?.subgraph?.resolveReference).toBeUndefined();
    expect(schema.getQueryType()!.getFields()._entities).toBeDefined();
  });

  it('accepts Apollo-style object and array schema modules', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      type Query {
        hello: String!
        goodbye: String!
      }
    `;

    const objectForm = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: {
            hello: () => 'hi',
            goodbye: () => 'bye',
          },
        },
      },
      { skipTransports: true },
    );
    const objectResult = await execute({
      schema: objectForm,
      document: parse('{ hello goodbye }'),
    });
    expect(objectResult.errors).toBeUndefined();
    expect(objectResult.data).toEqual({ hello: 'hi', goodbye: 'bye' });

    const arrayForm = await buildSubgraphSchema(
      [
        {
          typeDefs: parse(/* GraphQL */ `
            ${FEDERATION_AND_LOOKUP_DIRECTIVES}
            type Query {
              hello: String!
            }
          `),
          resolvers: { Query: { hello: () => 'hi' } },
        },
        {
          typeDefs: parse(/* GraphQL */ `
            extend type Query {
              goodbye: String!
            }
          `),
          resolvers: { Query: { goodbye: () => 'bye' } },
        },
      ],
      { skipTransports: true },
    );
    const arrayResult = await execute({
      schema: arrayForm,
      document: parse('{ hello goodbye }'),
    });
    expect(arrayResult.errors).toBeUndefined();
    expect(arrayResult.data).toEqual({ hello: 'hi', goodbye: 'bye' });
  });

  it('wires encapsulate @resolveTo so gql namespace resolves without upstream gql field', async () => {
    // Mesh encapsulate emits:
    //   Query.gql @resolveTo(sourceFieldName: "__typename")
    //   gqlQuery.books @resolveTo(..._encapsulated_gql_books) + @meshSource
    // Subgraph-only serve (no stitch planner) must install local resolvers;
    // otherwise HTTP wrapSchema forwards `{gql{books…}}` and upstream rejects it.
    const fetches: string[] = [];
    const typeDefs = /* GraphQL */ `
      directive @transport(
        subgraph: String!
        kind: String!
        location: String
        headers: [[String]]
        options: TransportOptions
      ) repeatable on SCHEMA
      directive @resolveTo(
        sourceName: String
        sourceTypeName: String
        sourceFieldName: String
        subgraph: String
      ) on FIELD_DEFINITION
      directive @meshSource(
        name: String!
        type: String
        subgraph: String!
      ) repeatable on SCALAR | OBJECT | FIELD_DEFINITION | ARGUMENT_DEFINITION | INTERFACE | UNION | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
      directive @link(url: String!, import: [String]) repeatable on SCHEMA
      directive @composeDirective(name: String) repeatable on SCHEMA
      directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
      directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
      directive @shareable repeatable on FIELD_DEFINITION | OBJECT

      schema
        @transport(kind: "http", subgraph: "GQL", location: "http://upstream/graphql")
        @link(
          url: "https://specs.graphql-mesh.dev/core/v0.1"
          import: ["@resolveTo", "@transport", { name: "@source", as: "@meshSource" }]
        )
        @link(
          url: "https://specs.apollo.dev/federation/v2.6"
          import: ["@composeDirective", "@inaccessible", "@key", "@shareable"]
        )
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @composeDirective(name: "@resolveTo")
        @composeDirective(name: "@transport")
        @composeDirective(name: "@meshSource") {
        query: Query
      }

      type Query @shareable {
        _encapsulated_gql_books: [Book!]!
          @meshSource(name: "books", type: "[Book!]!", subgraph: "GQL")
          @inaccessible
        gql: gqlQuery!
          @resolveTo(sourceName: "GQL", sourceTypeName: "Query", sourceFieldName: "__typename")
      }

      type Book @meshSource(name: "Book", subgraph: "GQL") @key(fields: "id") @shareable {
        id: ID!
        title: String!
      }

      type gqlQuery @shareable {
        books: [Book!]!
          @meshSource(name: "books", type: "[Book!]!", subgraph: "GQL")
          @resolveTo(
            sourceName: "GQL"
            sourceTypeName: "Query"
            sourceFieldName: "_encapsulated_gql_books"
          )
      }

      scalar TransportOptions
    `;

    const schema = await buildSubgraphSchema(typeDefs, {
      fetch: (async (_url: string, init?: { body?: string }) => {
        fetches.push(String(init?.body ?? ''));
        return Response.json({
          data: {
            books: [
              { id: '1', title: 'Book 1' },
              { id: '2', title: 'Book 2' },
            ],
          },
        });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          gql {
            books {
              id
              title
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      gql: {
        books: [
          { id: '1', title: 'Book 1' },
          { id: '2', title: 'Book 2' },
        ],
      },
    });
    expect(fetches).toEqual(['{"query":"{books{id title}}"}']);
  });

  it('wires singleton @merge entry points into _entities (multi-key + @requires args)', async () => {
    // Compose stamps resolveReference fieldName mappings as Mesh `@merge` when the
    // entry has multiple args / argsExpr. Gateway 3.1 serveSubgraph must honor those
    // the same way as `@lookup`, and pick the right entry from the representation.
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      directive @merge(
        subgraph: String!
        argsExpr: String
        keyArg: String
        keyField: String
        key: [String]
        additionalArgs: String
      ) on FIELD_DEFINITION

      extend schema
        @link(
          url: "https://specs.apollo.dev/federation/v2.6"
          import: ["@key", "@requires", "@external"]
        )
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
        @link(url: "https://graphql.github.io/graphql-federation-spec/draft", import: ["@lookup"])

      directive @requires(fields: String!) on FIELD_DEFINITION
      directive @external on FIELD_DEFINITION

      type Query {
        product(id: ID!): Product @lookup
        productBySkuAndPackage(sku: String!, package: String!): Product
          @merge(
            subgraph: "products"
            keyField: "sku package"
            argsExpr: "sku: $key.sku, package: $key.package"
          )
        user(email: ID!, totalProductsCreated: Int, yearsOfEmployment: Int): User
          @merge(
            subgraph: "products"
            keyField: "email"
            argsExpr: "email: $key.email, totalProductsCreated: $key.totalProductsCreated, yearsOfEmployment: $key.yearsOfEmployment"
          )
      }

      type Product @key(fields: "id") @key(fields: "sku package") {
        id: ID!
        sku: String
        package: String
        name: String
      }

      type User @key(fields: "email") {
        email: ID! @external
        totalProductsCreated: Int @external
        yearsOfEmployment: Int! @external
        averageProductsCreatedPerYear: Int
          @requires(fields: "totalProductsCreated yearsOfEmployment")
        name: String
      }
    `;

    const schema = await buildSubgraphSchema(
      {
        typeDefs,
        resolvers: {
          Query: {
            product: (_r, { id }) => ({ id, name: `by-id-${id}`, sku: null, package: null }),
            productBySkuAndPackage: (_r, { sku, package: pkg }) => ({
              id: 'from-sku',
              sku,
              package: pkg,
              name: `by-sku-${sku}`,
            }),
            user: (_r, { email, totalProductsCreated, yearsOfEmployment }) => ({
              email,
              name: 'Jane Smith',
              totalProductsCreated: totalProductsCreated ?? 1337,
              yearsOfEmployment: yearsOfEmployment ?? 10,
              averageProductsCreatedPerYear: Math.round(
                (totalProductsCreated ?? 1337) / (yearsOfEmployment ?? 10),
              ),
            }),
          },
        },
      },
      { skipTransports: true },
    );

    const byId = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'Product', id: 'apollo-federation' }],
      },
    });
    expect(byId.errors).toBeUndefined();
    expect(byId.data).toEqual({
      _entities: [{ id: 'apollo-federation', name: 'by-id-apollo-federation' }],
    });

    const bySku = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
              sku
              package
            }
          }
        }
      `),
      variableValues: {
        reps: [
          {
            __typename: 'Product',
            sku: 'federation',
            package: '@apollo/federation',
          },
        ],
      },
    });
    expect(bySku.errors).toBeUndefined();
    expect(bySku.data).toEqual({
      _entities: [
        {
          id: 'from-sku',
          name: 'by-sku-federation',
          sku: 'federation',
          package: '@apollo/federation',
        },
      ],
    });

    const userKey = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on User {
              email
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'User', email: 'support@apollographql.com' }],
      },
    });
    expect(userKey.errors).toBeUndefined();
    expect(userKey.data).toEqual({
      _entities: [{ email: 'support@apollographql.com', name: 'Jane Smith' }],
    });

    const userRequires = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on User {
              email
              averageProductsCreatedPerYear
            }
          }
        }
      `),
      variableValues: {
        reps: [
          {
            __typename: 'User',
            email: 'support@apollographql.com',
            totalProductsCreated: 1337,
            yearsOfEmployment: 10,
          },
        ],
      },
    });
    expect(userRequires.errors).toBeUndefined();
    expect(userRequires.data).toEqual({
      _entities: [
        {
          email: 'support@apollographql.com',
          averageProductsCreatedPerYear: 134,
        },
      ],
    });
  });

  it('builds nested merge args, keeps every entity fragment, and prefers a supplied key', async () => {
    const typeDefs = /* GraphQL */ `
      ${FEDERATION_AND_LOOKUP_DIRECTIVES}
      directive @merge(
        subgraph: String!
        argsExpr: String
        keyArg: String
        keyField: String
        key: [String]
        additionalArgs: String
      ) on FIELD_DEFINITION

      extend schema
        @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
        @link(url: "https://graphql.github.io/graphql-federation-spec/draft", import: ["@lookup"])

      type Query {
        productBySku(sku: String): Product
          @merge(subgraph: "products", keyField: "sku", argsExpr: "sku: $key.sku")
        product(id: ID): Product @lookup
        productByInput(input: ProductInput): Product
          @merge(subgraph: "products", keyField: "id", keyArg: "input.id")
      }

      input ProductInput {
        id: ID
      }

      type Product @key(fields: "id") @key(fields: "sku") {
        id: ID
        sku: String
        name: String
      }
    `;
    const schema = await buildSubgraphSchema({
      typeDefs,
      resolvers: {
        Query: {
          productBySku: (_: unknown, args: { sku?: string }) => ({
            sku: args.sku,
            name: `sku:${args.sku}`,
          }),
          product: (_: unknown, args: { id?: string }) => ({
            id: args.id,
            name: `id:${args.id}`,
          }),
          productByInput: (_: unknown, args: { input?: { id?: string } }) => ({
            id: args.input?.id,
            name: `input:${args.input?.id}`,
          }),
        },
      },
    });

    const byId = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
            }
            ... on Product {
              name
            }
          }
        }
      `),
      variableValues: { reps: [{ __typename: 'Product', id: '1' }] },
    });
    expect(byId.errors).toBeUndefined();
    expect(byId.data).toEqual({ _entities: [{ id: '1', name: 'id:1' }] });

    const nested = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              name
            }
          }
        }
      `),
      variableValues: { reps: [{ __typename: 'Product', id: '9' }] },
    });
    expect(nested.errors).toBeUndefined();
    expect((nested.data as any)._entities[0].name).toBe('id:9');

    const inputSchema = await buildSubgraphSchema({
      typeDefs: /* GraphQL */ `
        ${FEDERATION_AND_LOOKUP_DIRECTIVES}
        directive @merge(
          subgraph: String!
          argsExpr: String
          keyArg: String
          keyField: String
          key: [String]
          additionalArgs: String
        ) on FIELD_DEFINITION
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
        type Query {
          product(input: ProductInput!): Product
            @merge(subgraph: "products", keyField: "id", keyArg: "input.id")
        }
        input ProductInput {
          id: ID!
        }
        type Product @key(fields: "id") {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: {
          product: (_: unknown, args: { input: { id: string } }) => ({
            id: args.input.id,
            name: `nested:${args.input.id}`,
          }),
        },
      },
    });
    const nestedArgs = await execute({
      schema: inputSchema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              name
            }
          }
        }
      `),
      variableValues: { reps: [{ __typename: 'Product', id: '7' }] },
    });
    expect(nestedArgs.errors).toBeUndefined();
    expect(nestedArgs.data).toEqual({ _entities: [{ name: 'nested:7' }] });
  });

  it('resolves _entities through encapsulate @lookup + HTTP transport', async () => {
    // Hive Gateway 3.1+ serveSubgraph uses buildSubgraphSchema. Encapsulate leaves
    // `@lookup` on `_encapsulated_*` Query fields whose wrapSchema resolvers need a
    // Query-field-shaped ResolveInfo, not the `_entities` info from Apollo's
    // entitiesResolver (otherwise finalizeGatewayRequest empties the operation).
    const fetches: string[] = [];
    const typeDefs = /* GraphQL */ `
      directive @transport(
        subgraph: String!
        kind: String!
        location: String
        headers: [[String]]
        options: TransportOptions
      ) repeatable on SCHEMA
      directive @meshSource(
        name: String!
        type: String
        subgraph: String!
      ) repeatable on SCALAR | OBJECT | FIELD_DEFINITION | ARGUMENT_DEFINITION | INTERFACE | UNION | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
      directive @link(url: String!, import: [String]) repeatable on SCHEMA
      directive @composeDirective(name: String) repeatable on SCHEMA
      directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
      directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
      directive @lookup on FIELD_DEFINITION
      directive @is(field: String!) on ARGUMENT_DEFINITION

      schema
        @transport(kind: "http", subgraph: "subgraph-a", location: "http://upstream/graphql")
        @link(
          url: "https://specs.graphql-mesh.dev/core/v0.1"
          import: ["@transport", { name: "@source", as: "@meshSource" }]
        )
        @link(
          url: "https://graphql.github.io/graphql-federation-spec/draft"
          import: ["@lookup", "@is"]
        )
        @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key", "@inaccessible"])
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @composeDirective(name: "@transport")
        @composeDirective(name: "@meshSource") {
        query: Query
      }

      type Query {
        _encapsulated_SubgraphA_foo(id: ID! @is(field: "id")): SubgraphAFoo
          @meshSource(name: "foo", type: "Foo", subgraph: "subgraph-a")
          @lookup
          @inaccessible
      }

      type SubgraphAFoo @meshSource(name: "Foo", subgraph: "subgraph-a") @key(fields: "id") {
        id: ID!
        name: String
      }

      scalar TransportOptions
    `;

    const schema = await buildSubgraphSchema(typeDefs, {
      fetch: (async (_url: string, init?: { body?: string }) => {
        fetches.push(String(init?.body ?? ''));
        return Response.json({
          data: {
            foo: { id: '123', name: 'Foo 123' },
          },
        });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on SubgraphAFoo {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'SubgraphAFoo', id: '123' }],
      },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ id: '123', name: 'Foo 123' }],
    });
    expect(fetches.length).toBe(1);
    expect(fetches[0]).toContain('foo');
  });
});
