import { parse } from 'graphql';
import { composeAnnotatedSubgraphs } from '../src/index.js';

describe('Federation v2.12 @cacheTag validation', () => {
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
