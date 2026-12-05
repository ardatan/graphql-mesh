import { parse, print } from 'graphql';
import { composeAnnotatedSubgraphs } from '../src/index.js';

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
});
