import { parse, print } from 'graphql';
import { composeServices } from '@theguild/federation-composition';
import {
  clampFederationLinkVersion,
  clampFederationLinkVersions,
  composeAnnotatedSubgraphs,
  getMaxSupportedFederationVersion,
  MAX_ACCEPTED_FEDERATION_LINK_VERSION,
} from '../src/index.js';

function fedLinks(sdl: string) {
  return [...sdl.matchAll(/specs\.apollo\.dev\/federation\/(v\d+\.\d+)/g)].map(m => m[1]);
}

function clampSdl(sdl: string) {
  return print(clampFederationLinkVersion(parse(sdl, { noLocation: true })));
}

describe('clampFederationLinkVersion', () => {
  const max = getMaxSupportedFederationVersion();
  const guildMax = `v${max.major}.${max.minor}`;

  it('detects the highest federation version Guild composition supports', () => {
    const supported = (minor: number) =>
      !composeServices([
        {
          name: 'a',
          typeDefs: parse(`
            extend schema @link(url: "https://specs.apollo.dev/federation/v2.${minor}")
            type Query { a: String }
          `),
        },
      ]).errors?.some(e => e.extensions?.code === 'UNKNOWN_FEDERATION_LINK_VERSION');
    expect(supported(max.minor)).toBe(true);
    expect(supported(max.minor + 1)).toBe(false);
    expect(max.major).toBe(2);
    expect(max.minor).toBeGreaterThanOrEqual(9);
  });

  it('keeps the Mesh ceiling above Guild support and at v2.14', () => {
    expect(MAX_ACCEPTED_FEDERATION_LINK_VERSION).toEqual({ major: 2, minor: 14 });
    expect(MAX_ACCEPTED_FEDERATION_LINK_VERSION.minor).toBeGreaterThanOrEqual(max.minor);
  });

  it('leaves v2.6 and versions at Guild max unchanged', () => {
    const v26 = `extend schema @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])`;
    const doc = parse(v26, { noLocation: true });
    expect(clampFederationLinkVersion(doc)).toBe(doc);

    const atMax = `extend schema @link(url: "https://specs.apollo.dev/federation/${guildMax}")`;
    const maxDoc = parse(atMax, { noLocation: true });
    expect(clampFederationLinkVersion(maxDoc)).toBe(maxDoc);
  });

  it.each(['v2.10', 'v2.11', 'v2.12', 'v2.13', 'v2.14'])(
    'clamps %s to the Guild max and keeps imports and other args',
    version => {
      const out = clampSdl(`
        schema
          @link(url: "https://specs.apollo.dev/federation/${version}", import: ["@key", "@composeDirective"], as: "fed")
          @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect"]) {
          query: Query
        }
      `);
      expect(fedLinks(out)).toEqual([guildMax]);
      expect(out).toContain('import: ["@key", "@composeDirective"]');
      expect(out).toContain('as: "fed"');
      expect(out).toContain('https://specs.apollo.dev/connect/v0.4');
    },
  );

  it('clamps schema extensions as well', () => {
    const out = clampSdl(`
      extend schema @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
    `);
    expect(fedLinks(out)).toEqual([guildMax]);
    expect(out).toContain('import: ["@key"]');
  });

  it('does not clamp versions above the v2.14 ceiling', () => {
    const doc = parse(
      `extend schema @link(url: "https://specs.apollo.dev/federation/v2.15", import: ["@key"])`,
      { noLocation: true },
    );
    expect(clampFederationLinkVersion(doc)).toBe(doc);
  });

  it('returns untouched subgraphs as-is and clamps only the ones above Guild max', () => {
    const sg = (name: string, sdl: string) => ({ name, typeDefs: parse(sdl) });
    const unchanged = sg('a', 'type Query { a: String }');
    const low = sg('b', 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.6")');
    const high = sg('c', 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.14")');
    const [a, b, c] = clampFederationLinkVersions([unchanged, low, high]);
    expect(a).toBe(unchanged);
    expect(b).toBe(low);
    expect(fedLinks(print(c.typeDefs))).toEqual([guildMax]);
    expect(fedLinks(print(high.typeDefs))).toEqual(['v2.14']);
  });
});

describe('composeAnnotatedSubgraphs federation link clamp', () => {
  const connectSubgraph = (fedVersion: string) => ({
    name: 'rest',
    typeDefs: parse(/* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/federation/${fedVersion}", import: ["@key"])
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "api", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user(id: ID!): User
          @connect(source: "api", http: { GET: "/users/{$args.id}" }, selection: "id", entity: true)
      }
      type User @key(fields: "id") {
        id: ID!
      }
    `),
  });

  it('composes a Connect v0.4 subgraph linking federation v2.14', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.14')]);
    expect(result.errors ?? []).toEqual([]);
    expect(result.supergraphSdl).toBeTruthy();
    expect(result.supergraphSdl).not.toContain('federation/v2.14');
  });

  it('still composes a v2.6 link unchanged', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.6')]);
    expect(result.errors ?? []).toEqual([]);
    expect(result.supergraphSdl).toBeTruthy();
  });

  it('fails with the Invalid version error above v2.14', () => {
    const result = composeAnnotatedSubgraphs([connectSubgraph('v2.15')]);
    expect(
      (result.errors ?? []).some(e =>
        /Invalid version v2\.15 for the federation feature/.test(e.message),
      ),
    ).toBe(true);
  });

  it('leaves annotated subgraph inputs untouched', () => {
    const subgraph = connectSubgraph('v2.14');
    const result = composeAnnotatedSubgraphs([subgraph]);
    expect(result.annotatedSubgraphs[0]).toBe(subgraph);
    expect(print(subgraph.typeDefs)).toContain('federation/v2.14');
  });
});

describe('Federation v2.12 @cacheTag composition', () => {
  it('accepts @cacheTag from federation/v2.12 and propagates @join__directive + cacheTag/v0.1 to supergraph', () => {
    const productsSubgraph = {
      name: 'products',
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

        input ProductFilter {
          category: String!
        }

        type Org {
          id: ID!
          name: String!
        }

        type Query {
          products: [Product!]! @cacheTag(format: "products-list")
          product(id: ID!): Product @cacheTag(format: "product-{$args.id}")
          productsByFilter(filter: ProductFilter!): [Product!]!
            @cacheTag(format: "cat-{$args.filter.category}")
        }

        type Product
          @key(fields: "id org { id }")
          @cacheTag(format: "product")
          @cacheTag(format: "product-{$key.org.id}-{$key.id}") {
          id: ID!
          org: Org!
          name: String!
        }
      `),
    };

    const result = composeAnnotatedSubgraphs([productsSubgraph]);
    expect(result.errors ?? []).toEqual([]);
    const sdl = result.supergraphSdl!;
    expect(sdl).toContain('@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)');
    expect(sdl).toContain('@link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)');
    expect(sdl).toContain('directive @join__directive(');
    expect(sdl).toContain('scalar join__DirectiveArguments');
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "products-list"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "product-\{\$args\.id\}"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "cat-\{\$args\.filter\.category\}"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "product"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "product-\{\$key\.org\.id\}-\{\$key\.id\}"\s*\}\)/,
    );
    expect(sdl).not.toContain('specs.graphql-mesh.dev/cache/v0.1');
    expect(sdl).not.toContain('specs.graphql-mesh.dev/core/v0.1');
    expect(print(result.annotatedSubgraphs[0].typeDefs)).toContain('federation/v2.12');
    expect(print(result.annotatedSubgraphs[0].typeDefs)).toContain('@cacheTag');
  });

  it('merges identical @cacheTag formats across subgraphs and keeps distinct repeatable formats', () => {
    const products = {
      name: 'products',
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

        type Query {
          product(id: ID!): Product @cacheTag(format: "product-{$args.id}")
        }

        type Product
          @key(fields: "id")
          @cacheTag(format: "product-{$key.id}")
          @cacheTag(format: "catalog") {
          id: ID!
          name: String!
        }
      `),
    };
    const reviews = {
      name: 'reviews',
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.13", import: ["@key", "@cacheTag"])

        type Product
          @key(fields: "id")
          @cacheTag(format: "product-{$key.id}")
          @cacheTag(format: "reviews-{$key.id}") {
          id: ID!
          reviews: [String!]!
        }
      `),
    };
    const legacy = {
      name: 'inventory',
      typeDefs: parse(/* GraphQL */ `
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])

        type Product @key(fields: "id") {
          id: ID!
          inStock: Boolean!
        }
      `),
    };

    const result = composeAnnotatedSubgraphs([products, reviews, legacy]);
    expect(result.errors ?? []).toEqual([]);
    const sdl = result.supergraphSdl!;
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS, REVIEWS\], name: "cacheTag", args: \{\s*format: "product-\{\$key\.id\}"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[PRODUCTS\], name: "cacheTag", args: \{\s*format: "catalog"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[REVIEWS\], name: "cacheTag", args: \{\s*format: "reviews-\{\$key\.id\}"\s*\}\)/,
    );
  });

  it('supports aliased, singleton, and namespaced @cacheTag imports on federation v2.12..v2.14', () => {
    const aliased = {
      name: 'aliased',
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.12"
            import: ["@key", { name: "@cacheTag", as: "@myTag" }]
          )

        type Query {
          item(id: ID!): Item @myTag(format: "item-{$args.id}")
        }

        type Item @key(fields: "id") @myTag(format: "item-{$key.id}") {
          id: ID!
        }
      `),
    };
    const namespaced = {
      name: 'namespaced',
      typeDefs: parse(/* GraphQL */ `
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.14", as: "fed")

        type Query {
          ping: String @fed__cacheTag(format: "ping")
        }
      `),
    };
    const singletonImport = {
      name: 'singleton',
      typeDefs: parse(/* GraphQL */ `
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: "@cacheTag")

        type Query {
          pong: String @cacheTag(format: "pong")
        }
      `),
    };

    const result = composeAnnotatedSubgraphs([aliased, namespaced, singletonImport]);
    expect(result.errors ?? []).toEqual([]);
    const sdl = result.supergraphSdl!;
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[ALIASED\], name: "cacheTag", args: \{\s*format: "item-\{\$args\.id\}"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[ALIASED\], name: "cacheTag", args: \{\s*format: "item-\{\$key\.id\}"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[NAMESPACED\], name: "cacheTag", args: \{\s*format: "ping"\s*\}\)/,
    );
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[SINGLETON\], name: "cacheTag", args: \{\s*format: "pong"\s*\}\)/,
    );
  });

  it('omits cacheTag/v0.1 from the supergraph when @cacheTag is imported but unused', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'unused',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

          type Query {
            hello: String
          }
        `),
      },
    ]);
    expect(result.errors ?? []).toEqual([]);
    expect(result.supergraphSdl).not.toContain('specs.apollo.dev/cacheTag/v0.1');
  });

  it('coexists with Mesh cache/v0.1 @cacheControl in the same subgraph', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'catalog',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.12"
              import: ["@key", "@composeDirective", "@cacheTag"]
            )
            @link(url: "https://specs.graphql-mesh.dev/cache/v0.1", import: ["@cacheControl"])
            @composeDirective(name: "@cacheControl")

          enum CacheControlScope {
            PUBLIC
            PRIVATE
          }

          directive @cacheControl(
            maxAge: Int
            scope: CacheControlScope
            inheritMaxAge: Boolean
          ) on FIELD_DEFINITION | OBJECT | INTERFACE | UNION

          type Query {
            product(id: ID!): Product
              @cacheControl(maxAge: 60)
              @cacheTag(format: "product-{$args.id}")
          }

          type Product
            @key(fields: "id")
            @cacheControl(maxAge: 60)
            @cacheTag(format: "product-{$key.id}") {
            id: ID!
            name: String!
          }
        `),
      },
    ]);
    expect(result.errors ?? []).toEqual([]);
    const sdl = result.supergraphSdl!;
    expect(sdl).toContain('https://specs.graphql-mesh.dev/cache/v0.1');
    expect(sdl).toContain('@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)');
    expect(sdl).toContain('@cacheControl(maxAge: 60)');
    expect(sdl).toMatch(
      /@join__directive\(graphs: \[CATALOG\], name: "cacheTag", args: \{\s*format: "product-\{\$key\.id\}"\s*\}\)/,
    );
  });

  it('rejects @cacheTag imported from federation/v2.11 and earlier', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'old',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.11", import: ["@key", "@cacheTag"])

          type Query {
            hello: String @cacheTag(format: "hello")
          }
        `),
      },
    ]);
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(
      result.errors!.some(
        e =>
          e.extensions?.code === 'INVALID_LINK_DIRECTIVE_USAGE' && e.message.includes('@cacheTag'),
      ),
    ).toBe(true);
  });

  it('rejects @cacheTag imported from Mesh cache/v0.1 or core/v0.1', () => {
    for (const url of [
      'https://specs.graphql-mesh.dev/cache/v0.1',
      'https://specs.graphql-mesh.dev/core/v0.1',
    ]) {
      const result = composeAnnotatedSubgraphs([
        {
          name: 'bad',
          typeDefs: parse(/* GraphQL */ `
            extend schema
              @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
              @link(url: "${url}", import: ["@cacheTag"])
              @composeDirective(name: "@cacheTag")

            directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT

            type Query {
              hello: String @cacheTag(format: "hello")
            }
          `),
        },
      ]);
      expect(result.errors?.length).toBeGreaterThan(0);
      expect(result.errors![0].message).toContain(
        'must be imported from https://specs.apollo.dev/federation/v2.12',
      );
    }
  });

  it('validates @cacheTag locations, @key coverage, and placeholder syntax', () => {
    const invalidCases: Array<{ name: string; sdl: string; pattern: RegExp }> = [
      {
        name: 'non-Query field',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])
          type Query { product: Product }
          type Product @key(fields: "id") {
            id: ID!
            name: String @cacheTag(format: "name")
          }
        `,
        pattern: /only valid on root query fields/,
      },
      {
        name: 'Mutation field',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { ok: Boolean }
          type Mutation { update: Boolean @cacheTag(format: "update") }
        `,
        pattern: /only valid on root query fields/,
      },
      {
        name: 'non-entity object',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { item: Item }
          type Item @cacheTag(format: "item") { id: ID! }
        `,
        pattern: /requires at least one resolvable @key/,
      },
      {
        name: 'non-resolvable-only entity',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])
          type Query { item: Item }
          type Item @key(fields: "id", resolvable: false) @cacheTag(format: "item-{$key.id}") { id: ID! }
        `,
        pattern: /requires at least one resolvable @key/,
      },
      {
        name: 'key field missing from one of multiple resolvable @key directives',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])
          type Query { product: Product }
          type Product @key(fields: "upc") @key(fields: "name") @cacheTag(format: "p-{$key.upc}") {
            upc: String!
            name: String!
          }
        `,
        pattern: /must be selected in every resolvable @key/,
      },
      {
        name: '$key on Query field',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { user(id: ID!): String @cacheTag(format: "user-{$key.id}") }
        `,
        pattern: /use "\$args\.<argument>"/,
      },
      {
        name: '$args on entity object',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])
          type Query { user: User }
          type User @key(fields: "id") @cacheTag(format: "user-{$args.id}") { id: ID! }
        `,
        pattern: /use "\$key\.<field>"/,
      },
      {
        name: 'unknown argument in $args',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { user(id: ID!): String @cacheTag(format: "user-{$args.slug}") }
        `,
        pattern: /unknown argument "slug"/,
      },
      {
        name: 'list argument in $args',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { users(ids: [ID!]!): String @cacheTag(format: "users-{$args.ids}") }
        `,
        pattern: /list argument "ids"/,
      },
      {
        name: 'non-scalar object field in $key',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])
          type Query { p: Product }
          type Org { id: ID! }
          type Product @key(fields: "org { id }") @cacheTag(format: "p-{$key.org}") {
            org: Org!
          }
        `,
        pattern: /must be selected in every resolvable @key|scalar or enum/,
      },
      {
        name: 'interface location',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { node: Node }
          interface Node @cacheTag(format: "node") { id: ID! }
        `,
        pattern: /only valid on root query fields and resolvable entity object types/,
      },
      {
        name: 'malformed placeholder',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { hello: String @cacheTag(format: "hello-{$foo.bar}") }
        `,
        pattern: /invalid placeholder/,
      },
      {
        name: 'empty format string',
        sdl: `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])
          type Query { hello: String @cacheTag(format: "") }
        `,
        pattern: /non-empty string/,
      },
    ];

    for (const testCase of invalidCases) {
      const result = composeAnnotatedSubgraphs([
        {
          name: 'svc',
          typeDefs: parse(testCase.sdl),
        },
      ]);
      expect(result.errors?.length).toBeGreaterThan(0);
      expect(result.errors!.map(e => e.message).join('\n')).toMatch(testCase.pattern);
    }
  });
});
