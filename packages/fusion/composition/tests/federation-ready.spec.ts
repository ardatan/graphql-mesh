import {
  buildSchema,
  DirectiveLocation,
  GraphQLDirective,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
} from 'graphql';
import {
  assertSupportedMeshSpec,
  importMeshDirectives,
  MESH_GATEWAY_SOURCE_SPEC_URL,
  MESH_SUPPORTED_SPEC_VERSIONS,
  meshSpecUrl,
  parseMeshSpecUrl,
} from '@graphql-mesh/utils';
import { getDirectiveExtensions, printSchemaWithDirectives } from '@graphql-tools/utils';
import { composeSubgraphs } from '../src/compose.js';
import { importCustomDirectivesForComposition } from '../src/federation-utils.js';

describe('importMeshDirectives / Connectors compose', () => {
  it('meshSpecUrl trims slashes without regex ReDoS shape', () => {
    expect(meshSpecUrl('///thrift///')).toBe('https://specs.graphql-mesh.dev/thrift/v0.1');
    expect(meshSpecUrl('/sql/', '0.1')).toBe('https://specs.graphql-mesh.dev/sql/v0.1');
    // Long `/` prefix must stay linear-time (CodeQL: no `/^\/+|\/+$/`).
    const many = '/'.repeat(10_000) + 'mongo' + '/'.repeat(10_000);
    expect(meshSpecUrl(many)).toBe('https://specs.graphql-mesh.dev/mongo/v0.1');
  });

  it('parseMeshSpecUrl + assertSupportedMeshSpec enforce the Mesh spec contract', () => {
    expect(parseMeshSpecUrl(meshSpecUrl('sql'))).toEqual({
      name: 'sql',
      version: 'v0.1',
      url: meshSpecUrl('sql'),
      legacy: false,
    });
    expect(parseMeshSpecUrl(MESH_GATEWAY_SOURCE_SPEC_URL)).toMatchObject({
      name: 'core',
      version: 'v1.0',
      legacy: true,
    });
    expect(() =>
      assertSupportedMeshSpec({
        name: 'sql',
        supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
        links: [{ url: meshSpecUrl('sql', 'v9.9'), import: ['@sql'] }],
        required: true,
        consumer: 'test',
      }),
    ).toThrow(/unsupported Mesh spec "sql"/);
    expect(
      assertSupportedMeshSpec({
        name: 'core',
        supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
        links: [{ url: MESH_GATEWAY_SOURCE_SPEC_URL, import: ['@source'] }],
        required: true,
        acceptLegacyCore: true,
      })?.legacy,
    ).toBe(true);
  });

  it('imports explicit Mesh directives with @composeDirective and Mesh @link', () => {
    const sqlDirective = new GraphQLDirective({
      name: 'sql',
      locations: [DirectiveLocation.FIELD_DEFINITION, DirectiveLocation.OBJECT],
      args: {
        table: { type: GraphQLString },
      },
      isRepeatable: true,
    });
    const transportDirective = new GraphQLDirective({
      name: 'transport',
      locations: [DirectiveLocation.SCHEMA],
      args: {
        kind: { type: GraphQLString },
        subgraph: { type: GraphQLString },
      },
    });
    const Query = new GraphQLObjectType({
      name: 'Query',
      fields: {
        albums: {
          type: GraphQLString,
          extensions: {
            directives: {
              sql: [{ table: 'albums' }],
            },
          },
        },
      },
    });
    let schema = new GraphQLSchema({
      query: Query,
      directives: [sqlDirective, transportDirective],
      extensions: {
        directives: {
          transport: [{ kind: 'sql', subgraph: 'chinook' }],
        },
      },
    });

    schema = importMeshDirectives(
      importMeshDirectives(schema, ['@sql'], { url: meshSpecUrl('sql') }),
      ['@transport'],
    );
    const dirs = getDirectiveExtensions(schema);
    expect(dirs?.link?.some((l: { url?: string }) => l.url === meshSpecUrl('sql'))).toBe(true);
    expect(dirs?.link?.some((l: { url?: string }) => l.url === meshSpecUrl('core'))).toBe(true);
    const sqlImport = dirs?.link?.find((l: { url?: string }) => l.url === meshSpecUrl('sql'));
    const coreImport = dirs?.link?.find((l: { url?: string }) => l.url === meshSpecUrl('core'));
    expect(sqlImport?.import).toEqual(expect.arrayContaining(['@sql']));
    expect(coreImport?.import).toEqual(expect.arrayContaining(['@transport']));
    expect(dirs?.composeDirective).toEqual(
      expect.arrayContaining([{ name: '@sql' }, { name: '@transport' }]),
    );
    expect(
      dirs?.link?.some(
        (l: { url?: string; import?: string[] }) =>
          l.url?.startsWith('https://specs.apollo.dev/federation/') &&
          l.import?.includes('@composeDirective'),
      ),
    ).toBe(true);

    // Idempotent
    const again = importMeshDirectives(
      importMeshDirectives(schema, ['@sql'], { url: meshSpecUrl('sql') }),
      ['@transport'],
    );
    expect(getDirectiveExtensions(again)?.composeDirective).toEqual(dirs?.composeDirective);
  });

  it('does not emit @composeDirective(name: "@connect") - Apollo Connectors alignment', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        schema
          @link(url: "https://specs.apollo.dev/link/v1.0")
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
          @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
          query: Query
        }
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @connect(selection: String, http: ConnectHTTP, source: String) on FIELD_DEFINITION
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        input ConnectHTTP {
          GET: String
        }
        input SourceHTTP {
          baseURL: String!
        }
        type Query {
          hello: String @connect(source: "rest", http: { GET: "/hello" }, selection: "hello")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    expect(printSchemaWithDirectives(schema)).not.toMatch(
      /@composeDirective\(name:\s*"@connect"\)/,
    );
    const { supergraphSdl, errors } = composeSubgraphs([{ name: 'api', schema }]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).not.toMatch(/@composeDirective\(name:\s*"@connect"\)/);
    expect(supergraphSdl).toMatch(/@join__directive\([^)]*name:\s*"connect"/);
  });

  it('composes a pubsub/v0.1-only subgraph without requiring core/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(
            url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
            import: ["@pubsubOperation", "@pubsubPublish"]
          )
          @composeDirective(name: "@pubsubOperation")
          @composeDirective(name: "@pubsubPublish")

        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @pubsubOperation(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION
        directive @pubsubPublish(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION

        type Query {
          hello: String
        }
        type Mutation {
          createItem: String @pubsubPublish(pubsubTopic: "item_created")
        }
        type Subscription {
          itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const { supergraphSdl, errors } = composeSubgraphs([{ name: 'events', schema }]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).toContain('https://specs.graphql-mesh.dev/pubsub/v0.1');
    expect(supergraphSdl).not.toContain('https://specs.graphql-mesh.dev/core/v0.1');
    expect(supergraphSdl).toMatch(/@join__directive\([^)]*name:\s*"pubsubOperation"/);
    expect(supergraphSdl).toMatch(/@join__directive\([^)]*name:\s*"pubsubPublish"/);
  });

  it('rejects a subgraph importing pubsub directives from core/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(
            url: "https://specs.graphql-mesh.dev/core/v0.1"
            import: ["@pubsubOperation", "@pubsubPublish"]
          )
          @composeDirective(name: "@pubsubOperation")
          @composeDirective(name: "@pubsubPublish")

        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @pubsubOperation(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION
        directive @pubsubPublish(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION

        type Query {
          hello: String
        }
        type Subscription {
          itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    expect(() => composeSubgraphs([{ name: 'events', schema }])).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });

  it('does not auto-import unlinked @pubsubOperation / @pubsubPublish under core/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @pubsubOperation(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION
        directive @pubsubPublish(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION

        type Query {
          hello: String
        }
        type Mutation {
          createItem: String @pubsubPublish(pubsubTopic: "item_created")
        }
        type Subscription {
          itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const result = importCustomDirectivesForComposition(schema);
    const links = getDirectiveExtensions(result)?.link || [];
    expect(links).toEqual([]);
  });

  it('keeps pubsub/v0.1 and core/v0.1 separate when composing with custom directives', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])
          @composeDirective(name: "@pubsubOperation")

        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @pubsubOperation(subgraph: String, pubsubTopic: String!) on FIELD_DEFINITION
        directive @example(subgraph: String, value: String) repeatable on OBJECT

        type Query {
          hello: String
        }
        type Item @example(subgraph: "API", value: "demo") {
          id: ID!
        }
        type Subscription {
          itemCreated: Item @pubsubOperation(pubsubTopic: "item_created")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const { supergraphSdl, errors } = composeSubgraphs([{ name: 'API', schema }]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).toMatch(
      /@link\(url:\s*"https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1",\s*import:\s*\["@pubsubOperation"\]\)/,
    );
    expect(supergraphSdl).toMatch(
      /@link\(url:\s*"https:\/\/specs\.graphql-mesh\.dev\/core\/v0\.1",\s*import:\s*\["@example"\]\)/,
    );
    expect(supergraphSdl!.indexOf('specs.graphql-mesh.dev/pubsub/v0.1')).toBeLessThan(
      supergraphSdl!.indexOf('specs.graphql-mesh.dev/core/v0.1'),
    );
  });

  it('composes a federation/v2.12 @cacheTag GraphQLSchema without importing @cacheTag into core/v0.1 or cache/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        type Query {
          product(id: ID!): Product @cacheTag(format: "product-{$args.id}")
        }

        type Product @key(fields: "id") @cacheTag(format: "product-{$key.id}") {
          id: ID!
          name: String!
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const { supergraphSdl, errors } = composeSubgraphs([{ name: 'catalog', schema }]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).toContain(
      '@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)',
    );
    expect(supergraphSdl).toMatch(
      /@join__directive\(graphs: \[CATALOG\], name: "cacheTag", args: \{\s*format: "product-\{\$args\.id\}"\s*\}\)/,
    );
    expect(supergraphSdl).toMatch(
      /@join__directive\(graphs: \[CATALOG\], name: "cacheTag", args: \{\s*format: "product-\{\$key\.id\}"\s*\}\)/,
    );
    expect(supergraphSdl).not.toContain('specs.graphql-mesh.dev/core/v0.1');
    expect(supergraphSdl).not.toContain('specs.graphql-mesh.dev/cache/v0.1');
  });

  it('does not auto-import unlinked @cacheTag under core/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

        type Query {
          hello: String @cacheTag(format: "hello")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const result = importCustomDirectivesForComposition(schema);
    const links = getDirectiveExtensions(result)?.link || [];
    expect(links).toEqual([]);
  });

  it('does not auto-import unlinked protocol directives under core/v0.1', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        enum SqlKind {
          ROWS
        }
        directive @sql(table: String!, kind: SqlKind!) on FIELD_DEFINITION
        directive @thrift__rpc(function: String!, selection: String!) on FIELD_DEFINITION
        directive @protobuf__rpc(method: String!, selection: String!) on FIELD_DEFINITION
        directive @mongo__find(collection: String!) on FIELD_DEFINITION

        type Query {
          a: String @sql(table: "a", kind: ROWS)
          b: String @thrift__rpc(function: "b", selection: "$(string)")
          c: String @protobuf__rpc(method: "C", selection: "1(string): c")
          d: String @mongo__find(collection: "d")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    const result = importCustomDirectivesForComposition(schema);
    const links = getDirectiveExtensions(result)?.link || [];
    expect(links).toEqual([]);
  });

  it('rejects protocol directives without matching protocol @link, misplaced locations, and invalid binders during composeSubgraphs', () => {
    const missingSqlLink = buildSchema(
      /* GraphQL */ `
        enum SqlKind {
          ROWS
        }
        directive @sql(table: String!, kind: SqlKind!) on FIELD_DEFINITION
        type Query {
          albums: String @sql(table: "albums", kind: ROWS)
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    expect(() => composeSubgraphs([{ name: 'shop', schema: missingSqlLink }])).toThrow(
      /no supported sql @link was found/,
    );

    const badProtobufBinder = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/protobuf/v0.1", import: ["@protobuf__rpc"])
          @composeDirective(name: "@protobuf__rpc")
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @protobuf__rpc(method: String!, selection: String!) on FIELD_DEFINITION
        type Query {
          movies: String @protobuf__rpc(method: "List", selection: "1(varchar): movies")
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    expect(() => composeSubgraphs([{ name: 'movies', schema: badProtobufBinder }])).toThrow(
      /@protobuf__rpc\.selection has invalid compact syntax on field "Query\.movies": unknown protobuf type "varchar"/,
    );

    const misplacedHoist = buildSchema(
      /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
          @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@hoist"])
          @composeDirective(name: "@hoist")
        scalar _HoistConfig
        directive @link(url: String!, import: [String]) repeatable on SCHEMA
        directive @composeDirective(name: String!) repeatable on SCHEMA
        directive @hoist(pathConfig: _HoistConfig) on OBJECT
        type Query {
          ok: Item
        }
        type Item @hoist(pathConfig: ["id"]) {
          id: ID!
        }
      `,
      { assumeValid: true, assumeValidSDL: true },
    );
    expect(() => composeSubgraphs([{ name: 'api', schema: misplacedHoist }])).toThrow(
      /@hoist is only allowed on FIELD_DEFINITION; found on type "Item" \(OBJECT\)/,
    );
  });

  it.each([
    ['cacheControl', 'directive @cacheControl(maxAge: Int) on FIELD_DEFINITION', '(maxAge: 5)'],
    ['rateLimit', 'directive @rateLimit(max: Int) on FIELD_DEFINITION', '(max: 2)'],
    ['skipAuth', 'directive @skipAuth on FIELD_DEFINITION', ''],
  ])('composes a subgraph declaring an unlinked custom @%s', (name, definition, args) => {
    const schema = buildSchema(`${definition}\ntype Query { hello: String @${name}${args} }`, {
      assumeValid: true,
      assumeValidSDL: true,
    });
    const { errors } = composeSubgraphs([{ name: 'api', schema }]);
    expect(errors).toBeUndefined();
  });
});
