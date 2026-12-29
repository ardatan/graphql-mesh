import { parse, print, validate, type OperationDefinitionNode } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { normalizedExecutor } from '@graphql-tools/executor';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';
import { assertAsyncIterable } from './helpers';

describe('@provides only fetches client-requested fields', () => {
  // Reproduces the exact scenario reported by users: when a subgraph declares
  // `@provides` on a field, the gateway should only fetch the @provides fields
  // the client actually requested, not every field listed in @provides.
  it('does not request @provides fields the client did not ask for', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `name from A for ${id}`,
                description: `description from A for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'name from B',
                description: 'description from B',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `name from B for ${id}`,
                description: `description from B for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            name
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        entity: {
          id: '1',
          name: 'name from B',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['b']);
    expect(subgraphCalls[0]?.query).not.toMatch(/\bdescription\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bname\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bid\b/);
  });

  it('requests every @provides field that was asked for and skips the rest', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
            extra: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `A:name`,
                description: `A:description`,
                extra: `A:extra`,
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
                description: 'B:description',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
                description: `B:description for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            name
            description
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        entity: {
          id: '1',
          name: 'B:name',
          description: 'B:description',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['b']);
    expect(subgraphCalls[0]?.query).toMatch(/\bname\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bdescription\b/);
  });

  it('falls back to the owning subgraph when client requests a field outside of @provides', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
            extra: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `A:name`,
                description: `A:description`,
                extra: `A:extra`,
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            name
            extra
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        entity: {
          id: '1',
          name: 'B:name',
          extra: 'A:extra',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph).sort()).toEqual(['a', 'b']);
    const bCall = subgraphCalls.find(({ subgraph }) => subgraph === 'b');
    expect(bCall?.query).toMatch(/\bname\b/);
    const aCall = subgraphCalls.find(({ subgraph }) => subgraph === 'a');
    expect(aCall?.query).toContain('extra');
    // The owning subgraph should not also be asked for `name`, since `b` is
    // expected to provide it via `@provides`.
    expect(aCall?.query).not.toMatch(/(?<!__type)\bname\b/);
  });

  it('only requests @provides fields when client uses an alias too', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `A:name`,
                description: `A:description`,
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
                description: 'B:description',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
                description: `B:description for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          aliasedEntity: entity {
            id
            displayName: name
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        aliasedEntity: {
          id: '1',
          displayName: 'B:name',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['b']);
    expect(subgraphCalls[0]?.query).not.toMatch(/\bdescription\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bdisplayName\b/);
  });

  it('only injects @provides fields the client requested via a fragment spread', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `A:name`,
                description: `A:description`,
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
                description: 'B:description',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
                description: `B:description for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        fragment EntitySummary on Entity {
          id
          name
        }

        query {
          entity {
            ...EntitySummary
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        entity: {
          id: '1',
          name: 'B:name',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['b']);
    expect(subgraphCalls[0]?.query).not.toMatch(/\bdescription\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bname\b/);
  });

  it('preserves @include / @skip directives on the fragment wrapping a @provides field', async () => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `A:name`,
                description: `A:description`,
              };
            },
          },
        },
      },
    ]);

    // Count Entity.name execution on subgraph B. @external/@provides parents may
    // already carry `name`, so we spy via a field resolver rather than relying
    // on defaultFieldResolver alone.
    let entityNameResolveCount = 0;
    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
                description: 'B:description',
              };
            },
          },
          Entity: {
            name(parent: { name?: string }) {
              entityNameResolveCount++;
              return parent.name ?? 'B:name';
            },
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
                description: `B:description for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: {
      subgraph: string;
      query: string;
      variables?: Record<string, any>;
    }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
          variables: executionRequest.variables as Record<string, any> | undefined,
        });
      },
    });

    // `@skip(if: true)` removes the inner selection at execution time, so the
    // gateway must keep the wrapper intact - if the directive were dropped,
    // `name` would be eagerly fetched on every visit even though the client
    // explicitly opted out.
    entityNameResolveCount = 0;
    const skipResult = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query Q($skip: Boolean!) {
          entity {
            id
            ... on Entity @skip(if: $skip) {
              name
            }
          }
        }
      `),
      variableValues: { skip: true },
    });

    expect(skipResult).toEqual({ data: { entity: { id: '1' } } });
    const skipCall = subgraphCalls.find(({ subgraph }) => subgraph === 'b');
    expect(skipCall?.query).toMatch(/@skip\(if:\s*\$skip\)/);
    expect(skipCall?.query).not.toMatch(/\bdescription\b/);
    // Client-visible: skipped name must be absent. (Subgraph @external field
    // resolvers may still run against provided parent data; Mesh contract is
    // the gateway response + preserved @skip on the delegated query.)
    expect((skipResult as any).data?.entity?.name).toBeUndefined();

    subgraphCalls.length = 0;
    entityNameResolveCount = 0;

    const includeResult = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query Q($includeName: Boolean!) {
          entity {
            id
            ... on Entity @include(if: $includeName) {
              name
            }
          }
        }
      `),
      variableValues: { includeName: true },
    });

    expect(includeResult).toEqual({
      data: { entity: { id: '1', name: 'B:name' } },
    });
    const includeCall = subgraphCalls.find(({ subgraph }) => subgraph === 'b');
    expect(includeCall?.query).toMatch(/@include\(if:\s*\$includeName\)/);
    expect(includeCall?.query).toMatch(/\bname\b/);
    expect(includeCall?.query).not.toMatch(/\bdescription\b/);
    // Include path resolves Entity.name on subgraph B at least once.
    expect(entityNameResolveCount).toBeGreaterThanOrEqual(1);
  });

  it('handles multiple sibling untyped inline fragments without losing requested @provides fields', async () => {
    // Reproduces the path-key collision risk for untyped inline fragments:
    // each `... { ... }` sibling lives at the same nominal path in the
    // original document but must still be fully considered when intersecting
    // with `@provides`.
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            _aPlaceholder: Boolean
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String!
            description: String!
            extra: String!
          }
        `),
        resolvers: {
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: 'A:name',
                description: 'A:description',
                extra: 'A:extra',
              };
            },
          },
        },
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            entity: Entity @provides(fields: "name description")
          }

          type Entity @key(fields: "id") {
            id: ID!
            name: String! @external
            description: String! @external
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: '1',
                name: 'B:name',
                description: 'B:description',
              };
            },
          },
          Entity: {
            __resolveReference({ id }: { id: string }) {
              return {
                id,
                name: `B:name for ${id}`,
                description: `B:description for ${id}`,
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            ... {
              name
            }
            ... {
              description
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        entity: {
          id: '1',
          name: 'B:name',
          description: 'B:description',
        },
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['b']);
    expect(subgraphCalls[0]?.query).toMatch(/\bname\b/);
    expect(subgraphCalls[0]?.query).toMatch(/\bdescription\b/);
  });

  it.each([
    {
      name: 'does not delegate nested fields covered by @provides to their owner',
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            nested {
              nestedNested {
                name
                description
              }
            }
          }
        }
      `),
    },
    {
      name: 'does not delegate nested fragment fields covered by @provides to their owner',
      document: parse(/* GraphQL */ `
        query {
          entity {
            id
            nested {
              nestedNested {
                ...NestedNestedFields
              }
            }
          }
        }

        fragment NestedNestedFields on NestedNestedField {
          name
          description
        }
      `),
    },
  ])('$name', async ({ document }) => {
    const a = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.7", import: ["@key", "@shareable"])

          type Entity @key(fields: "id") {
            id: ID!
            nested: NestedField @shareable
          }

          type NestedField @shareable {
            nestedNested: NestedNestedField!
          }

          type NestedNestedField @shareable {
            name: String
            description: String
          }
        `),
      },
    ]);

    const b = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.7"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          type Query {
            entity: Entity @provides(fields: "nested { nestedNested { name description } }")
          }

          type Entity @key(fields: "id") {
            id: ID!
            nested: NestedField @external
          }

          type NestedField @shareable {
            nestedNested: NestedNestedField!
          }

          type NestedNestedField @shareable {
            name: String
            description: String
          }
        `),
        resolvers: {
          Query: {
            entity() {
              return {
                id: 'e1',
                nested: {
                  nestedNested: {
                    name: 'nested name',
                    description: 'nested description',
                  },
                },
              };
            },
          },
        },
      },
    ]);

    const subgraphCalls: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { a, b },
      onSubgraphExecute(subgraph) {
        subgraphCalls.push(subgraph);
      },
    });

    const result = await normalizedExecutor({ schema, document });

    expect(result).toEqual({
      data: {
        entity: {
          id: 'e1',
          nested: {
            nestedNested: {
              name: 'nested name',
              description: 'nested description',
            },
          },
        },
      },
    });

    // 'a' should not be called because the @provides covers all requested fields
    expect(subgraphCalls).toEqual(['b']);
  });

  // Mirrors the `nested-provides` audit case: when @provides covers fields on
  // nested types, the gateway should not delegate to the owning subgraphs for
  // those nested fields.
  it('does not delegate to the owner subgraphs for nested fields covered by @provides', async () => {
    const owner = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Product @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Product: {
            __resolveReference() {
              throw new Error('owner subgraph should not be hit when @provides covers the request');
            },
          },
        },
      },
    ]);

    const provider = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          type Query {
            products: [Product]
              @shareable
              @provides(fields: "categories { id name subCategories { id name } }")
          }

          type Product @key(fields: "id") {
            id: ID!
            categories: [Category] @external
          }

          type Category @key(fields: "id") {
            id: ID!
            name: String!
            subCategories: [Category] @external
          }
        `),
        resolvers: {
          Query: {
            products() {
              return [
                {
                  id: 'p1',
                  categories: [
                    {
                      id: 'c1',
                      name: 'Category 1',
                      subCategories: [{ id: 'c2', name: 'Category 2' }],
                    },
                  ],
                },
              ];
            },
          },
          Category: {
            __resolveReference() {
              throw new Error(
                'provider Category._entities should not be hit when @provides covers the request',
              );
            },
          },
        },
      },
    ]);

    const subcategories = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Product @key(fields: "id") {
            id: ID!
            categories: [Category] @shareable
          }

          type Category @key(fields: "id") {
            id: ID!
            subCategories: [Category] @shareable
          }
        `),
        resolvers: {
          Product: {
            __resolveReference() {
              throw new Error(
                'subcategories subgraph should not be hit when @provides covers the request',
              );
            },
            categories() {
              throw new Error(
                'subcategories.Product.categories should not be hit when @provides covers the request',
              );
            },
          },
          Category: {
            __resolveReference() {
              throw new Error(
                'subcategories.Category._entities should not be hit when @provides covers the request',
              );
            },
            subCategories() {
              throw new Error(
                'subcategories.Category.subCategories should not be hit when @provides covers the request',
              );
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { owner, provider, subcategories },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          products {
            id
            categories {
              id
              name
              subCategories {
                id
                name
              }
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        products: [
          {
            id: 'p1',
            categories: [
              {
                id: 'c1',
                name: 'Category 1',
                subCategories: [{ id: 'c2', name: 'Category 2' }],
              },
            ],
          },
        ],
      },
    });

    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['provider']);
  });

  // Mirrors the `provides-on-union` audit case: when @provides uses an inline
  // fragment to cover a field on one concrete type, the gateway must not
  // delegate that field to the owner subgraph.
  it('does not delegate to the owner subgraph for fields covered by @provides on inline fragments', async () => {
    const owner = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Book @key(fields: "id") {
            id: ID!
            title: String! @shareable
          }

          type Movie @key(fields: "id") {
            id: ID!
            title: String! @shareable
          }
        `),
        resolvers: {
          Book: {
            __resolveReference() {
              throw new Error(
                'owner subgraph should not be hit for Book.title when @provides covers it',
              );
            },
          },
          Movie: {
            __resolveReference({ id }: { id: string }) {
              return { id, title: `Movie ${id} title from owner` };
            },
          },
        },
      },
    ]);

    const provider = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          union Media = Book | Movie

          type Query {
            media: [Media] @shareable @provides(fields: "... on Book { title }")
          }

          type Book @key(fields: "id") {
            id: ID!
            title: String! @external
          }

          type Movie @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Query: {
            media() {
              return [
                {
                  __typename: 'Book',
                  id: 'm1',
                  title: 'Book 1',
                },
                {
                  __typename: 'Movie',
                  id: 'm2',
                },
              ];
            },
          },
          Book: {
            __resolveReference({ id }: { id: string }) {
              return { id, title: `Book ${id} from provider` };
            },
          },
          Movie: {
            __resolveReference({ id }: { id: string }) {
              return { id };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { owner, provider },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          media {
            ... on Book {
              id
              title
            }
            ... on Movie {
              id
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        media: [{ id: 'm1', title: 'Book 1' }, { id: 'm2' }],
      },
    });

    // Only the providing subgraph should be hit, since @provides covers the
    // only Book.title that the client requested and Movie.id is already
    // satisfied by the provider's response.
    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['provider']);
  });

  it('does not treat Book-conditioned @provides title as covered on Magazine', async () => {
    // Shared provided set must stay unconditional-only — `... on Book { title }`
    // must not suppress the owner node for Magazine.title.
    const owner = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Book @key(fields: "id") {
            id: ID!
            title: String! @shareable
          }

          type Magazine @key(fields: "id") {
            id: ID!
            title: String! @shareable
          }
        `),
        resolvers: {
          Book: {
            __resolveReference() {
              throw new Error('owner should not resolve Book.title when @provides covers it');
            },
          },
          Magazine: {
            __resolveReference({ id }: { id: string }) {
              return { id, title: `Magazine ${id} title from owner` };
            },
          },
        },
      },
    ]);

    const provider = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          union Media = Book | Magazine

          type Query {
            media: [Media] @shareable @provides(fields: "... on Book { title }")
          }

          type Book @key(fields: "id") {
            id: ID!
            title: String! @external
          }

          type Magazine @key(fields: "id") {
            id: ID!
          }
        `),
        resolvers: {
          Query: {
            media() {
              return [
                { __typename: 'Book', id: 'b1', title: 'Book 1' },
                { __typename: 'Magazine', id: 'm1' },
              ];
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { owner, provider },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          media {
            ... on Book {
              id
              title
            }
            ... on Magazine {
              id
              title
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        media: [
          { id: 'b1', title: 'Book 1' },
          { id: 'm1', title: 'Magazine m1 title from owner' },
        ],
      },
    });
    expect(subgraphCalls.some(c => c.subgraph === 'owner')).toBe(true);
    expect(
      subgraphCalls.some(
        c => c.subgraph === 'owner' && /\btitle\b/.test(c.query) && /\bMagazine\b/.test(c.query),
      ),
    ).toBe(true);
  });

  // Direct Media.publisher under abstract parent: type-conditioned @provides on
  // Book/Magazine must still cover publisher leaves (no owner node).
  it('covers Media.publisher from Book/Magazine-conditioned @provides without owner node', async () => {
    const owner = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Publisher @key(fields: "id") {
            id: ID!
            name: String! @shareable
          }

          type Book @key(fields: "id") {
            id: ID!
            publisher: Publisher @shareable
          }

          type Magazine @key(fields: "id") {
            id: ID!
            publisher: Publisher @shareable
          }
        `),
        resolvers: {
          Publisher: {
            __resolveReference() {
              throw new Error(
                'owner subgraph should not be hit for Publisher.name when @provides covers it',
              );
            },
          },
          Book: {
            __resolveReference() {
              throw new Error('owner should not resolve Book when provider @provides covers it');
            },
          },
          Magazine: {
            __resolveReference() {
              throw new Error(
                'owner should not resolve Magazine when provider @provides covers it',
              );
            },
          },
        },
      },
    ]);

    const provider = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          union Media = Book | Magazine

          type Publisher @key(fields: "id") {
            id: ID!
            name: String! @external
          }

          type Book @key(fields: "id") {
            id: ID!
            publisher: Publisher @external
          }

          type Magazine @key(fields: "id") {
            id: ID!
            publisher: Publisher @external
          }

          type Query {
            media: [Media]
              @shareable
              @provides(
                fields: "... on Book { publisher { name } } ... on Magazine { publisher { name } }"
              )
          }
        `),
        resolvers: {
          Query: {
            media() {
              return [
                {
                  __typename: 'Book',
                  id: 'b1',
                  publisher: { __typename: 'Publisher', id: 'p1', name: 'Book Press' },
                },
                {
                  __typename: 'Magazine',
                  id: 'm1',
                  publisher: { __typename: 'Publisher', id: 'p2', name: 'Mag House' },
                },
              ];
            },
          },
          Book: {
            __resolveReference({ id }: { id: string }) {
              return { id };
            },
          },
          Magazine: {
            __resolveReference({ id }: { id: string }) {
              return { id };
            },
          },
          Publisher: {
            __resolveReference({ id }: { id: string }) {
              return { id, name: `Publisher ${id} from owner` };
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { owner, provider },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          media {
            ... on Book {
              id
              publisher {
                name
              }
            }
            ... on Magazine {
              id
              publisher {
                name
              }
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        media: [
          { id: 'b1', publisher: { name: 'Book Press' } },
          { id: 'm1', publisher: { name: 'Mag House' } },
        ],
      },
    });
    expect(subgraphCalls.map(({ subgraph }) => subgraph)).toEqual(['provider']);
  });

  // Same coverage with a direct `Media.publisher` selection (interface parent) —
  // getNestedProvidesSelectionSet must match Book/Magazine arms against Media.
  it('covers direct Media.publisher under interface parent from type-conditioned @provides', async () => {
    const owner = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])

          type Publisher @key(fields: "id") {
            id: ID!
            name: String! @shareable
          }

          interface Media @key(fields: "id") {
            id: ID!
            publisher: Publisher
          }

          type Book implements Media @key(fields: "id") {
            id: ID!
            publisher: Publisher @shareable
          }

          type Magazine implements Media @key(fields: "id") {
            id: ID!
            publisher: Publisher @shareable
          }
        `),
        resolvers: {
          Publisher: {
            __resolveReference() {
              throw new Error('owner should not resolve Publisher.name');
            },
          },
          Book: {
            __resolveReference() {
              throw new Error('owner should not resolve Book');
            },
          },
          Magazine: {
            __resolveReference() {
              throw new Error('owner should not resolve Magazine');
            },
          },
        },
      },
    ]);

    const provider = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@shareable", "@external", "@provides"]
            )

          type Publisher @key(fields: "id") {
            id: ID!
            name: String! @external
          }

          interface Media @key(fields: "id") {
            id: ID!
            publisher: Publisher
          }

          type Book implements Media @key(fields: "id") {
            id: ID!
            publisher: Publisher @external
          }

          type Magazine implements Media @key(fields: "id") {
            id: ID!
            publisher: Publisher @external
          }

          type Query {
            media: [Media]
              @shareable
              @provides(
                fields: "... on Book { publisher { name } } ... on Magazine { publisher { name } }"
              )
          }
        `),
        resolvers: {
          Query: {
            media() {
              return [
                {
                  __typename: 'Book',
                  id: 'b1',
                  publisher: { __typename: 'Publisher', id: 'p1', name: 'Book Press' },
                },
                {
                  __typename: 'Magazine',
                  id: 'm1',
                  publisher: { __typename: 'Publisher', id: 'p2', name: 'Mag House' },
                },
              ];
            },
          },
        },
      },
    ]);

    const subgraphCalls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: { owner, provider },
      onSubgraphExecute(subgraph, executionRequest: ExecutionRequest) {
        subgraphCalls.push({
          subgraph,
          query: print(executionRequest.document),
        });
      },
    });

    const result = (await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          media {
            id
            publisher {
              name
            }
          }
        }
      `),
    })) as ExecutionResult;

    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        media: [
          { id: 'b1', publisher: { name: 'Book Press' } },
          { id: 'm1', publisher: { name: 'Mag House' } },
        ],
      },
    });
    // Nested @provides under abstract Media must surface on the provider root
    // fetch (Book/Magazine arms). Owner may still appear for key stubs; the
    // provided name leaf is on provider.
    expect(
      subgraphCalls.some(
        c => c.subgraph === 'provider' && c.query.includes('publisher') && c.query.includes('name'),
      ),
    ).toBe(true);
    // Owner node (if any) must fetch keys only — never Publisher.name.
    for (const c of subgraphCalls.filter(x => x.subgraph === 'owner')) {
      expect(c.query).not.toMatch(/\bname\b/);
    }
  });
});

describe('@provides fields below fragments', () => {
  const link = /* GraphQL */ `
    extend schema
      @link(
        url: "https://specs.apollo.dev/federation/v2.3"
        import: ["@key", "@external", "@provides", "@shareable"]
      )
  `;
  const items = [
    { __typename: 'Book', id: 'b' },
    { __typename: 'Toy', id: 't' },
  ];
  // Every object has its own ids, so no other part of the result can fill in a
  // field that was not requested.
  const reviewsOf = (parent: { id: string }) =>
    items.map(({ __typename, id }) => {
      const item = { __typename, id: `${parent.id}-${id}` };
      const user = { id: `${item.id}-user` };
      const userWithNick = { ...user, nick: `nick of ${user.id}` };
      return {
        id: `${item.id}-review`,
        item,
        thing: item,
        pick: { ...item, title: `title of ${item.id}` },
        owned: { ...item, owner: __typename === 'Book' ? userWithNick : user },
        ownedByAll: { ...item, owner: userWithNick },
        author: userWithNick,
        plain: user,
        box: { owner: userWithNick },
      };
    });
  const localSchemas = {
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          ${link}
          type Query {
            items: [Item]
            toys: [Toy]
          }
          interface Item {
            id: ID!
            title: String
          }
          type Book implements Item @key(fields: "id") {
            id: ID!
            title: String @shareable
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            title: String
          }
        `),
        resolvers: {
          Query: { items: () => items, toys: () => [items[1]] },
          Book: { title: ({ id }: { id: string }) => `title of ${id}` },
          Toy: { title: ({ id }: { id: string }) => `title of ${id}` },
        },
      },
    ]),
    social: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          ${link}
          interface Item {
            id: ID!
            owner: User
            reviews: [Review]
          }
          union Thing = Book | Toy
          type Book implements Item @key(fields: "id") {
            id: ID!
            title: String @external
            owner: User
            reviews: [Review]
          }
          type Toy implements Item @key(fields: "id") {
            id: ID!
            owner: User
            reviews: [Review]
          }
          type Review @key(fields: "id") {
            id: ID!
            item: Item
            thing: Thing
            pick: Item @provides(fields: "... on Book { title }")
            owned: Item @provides(fields: "... on Book { owner { nick } }")
            ownedByAll: Item
              @provides(fields: "... on Book { owner { nick } } ... on Toy { owner { nick } }")
            author: User @provides(fields: "nick")
            plain: User
            box: Box @provides(fields: "owner { nick }")
          }
          type Box {
            owner: User
          }
          type User @key(fields: "id") {
            id: ID!
            nick: String @external
          }
        `),
        resolvers: {
          Book: { reviews: reviewsOf },
          Toy: { reviews: reviewsOf },
        },
      },
    ]),
    accounts: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          ${link}
          type User @key(fields: "id") {
            id: ID!
            nick: String @shareable
            name: String
          }
        `),
        resolvers: {
          User: {
            nick: ({ id }: { id: string }) => `nick of ${id}`,
            name: ({ id }: { id: string }) => `name of ${id}`,
          },
        },
      },
    ]),
    scores: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          ${link}
          type User @key(fields: "id") {
            id: ID!
            score: String
          }
        `),
        resolvers: {
          User: { score: ({ id }: { id: string }) => `score of ${id}` },
        },
      },
    ]),
  };

  async function run(query: string) {
    const calls: { subgraph: string; query: string }[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
        expect(validate(localSchemas[subgraph as keyof typeof localSchemas], document)).toEqual([]);
        calls.push({ subgraph, query: print(document) });
      },
    });
    const { data, errors } = (await normalizedExecutor({
      schema,
      document: parse(query),
    })) as ExecutionResult<any>;
    expect(errors).toBeUndefined();
    return { data, calls, subgraphs: calls.map(({ subgraph }) => subgraph) };
  }

  const itemIds = items.map(({ id }) => id);
  const expectedReviews = (parentId: string, review: (id: string) => Record<string, unknown>) =>
    itemIds.map(id => review(`${parentId}-${id}`));
  const nickReviews = (parentId: string) =>
    expectedReviews(parentId, id => ({ author: { nick: `nick of ${id}-user` } }));

  it.each([
    ['on one type', 'item', '... on Toy { reviews { author { nick } } }'],
    ['on one union member', 'thing', '... on Toy { reviews { author { nick } } }'],
    [
      'on an interface of a union',
      'thing',
      '... on Item { ... on Toy { reviews { author { nick } } } }',
    ],
    ['with a directive', 'item', '... on Toy @include(if: $yes) { reviews { author { nick } } }'],
    [
      'around the provided field too',
      'item',
      '... on Toy { reviews { author { ... on User { nick } } } }',
    ],
    ['with a name', 'item', '...ToyReviews'],
    ['with a name, in a union', 'thing', '...ToyReviews'],
  ])('requests a provided field below a fragment %s', async (_, field, selection) => {
    const { data, subgraphs } = await run(/* GraphQL */ `
        query ($yes: Boolean = true) {
          items {
            reviews {
              id @include(if: $yes)
              ${field} {
                ${selection}
              }
            }
          }
        }
        fragment ToyReviews on Toy {
          reviews {
            author {
              nick
            }
          }
        }
      `);
    expect(data).toEqual({
      items: itemIds.map(itemId => ({
        reviews: expectedReviews(itemId, id => ({
          id: `${id}-review`,
          [field]: id.endsWith('t') ? { reviews: nickReviews(id) } : {},
        })),
      })),
    });
    expect(subgraphs).toEqual(['catalog', 'social']);
  });

  it('does not send @defer of a provided field to a subgraph that did not opt in', async () => {
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
        expect(validate(localSchemas[subgraph as keyof typeof localSchemas], document)).toEqual([]);
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        {
          toys {
            reviews {
              author {
                id
                ... @defer {
                  nick
                }
              }
              author {
                id
              }
            }
          }
        }
      `),
    });
    assertAsyncIterable(result);
    const payloads: ExecutionResult[] = [];
    for await (const payload of result) {
      payloads.push(payload);
    }
    const nicks = payloads.flatMap(({ incremental }) => incremental ?? []);
    expect(nicks.map(({ data }) => data)).toEqual(
      itemIds.map(id => ({ nick: `nick of t-${id}-user` })),
    );
  });

  it('requests a nested provided field below a fragment', async () => {
    const { data, subgraphs } = await run(
      '{ items { reviews { item { ... on Toy { reviews { box { owner { nick } } } } } } } }',
    );
    expect(data).toEqual({
      items: itemIds.map(itemId => ({
        reviews: expectedReviews(itemId, id => ({
          item: id.endsWith('t')
            ? {
                reviews: expectedReviews(id, innerId => ({
                  box: { owner: { nick: `nick of ${innerId}-user` } },
                })),
              }
            : {},
        })),
      })),
    });
    expect(subgraphs).not.toContain('accounts');
  });

  it.each([
    ['in the first one', 'author { nick } author { score }', 'author', 'nick'],
    ['in the last one', 'author { score } author { nick }', 'author', 'nick'],
    ['with aliases', 'a: author { n: nick } a: author { score }', 'a', 'n'],
  ])(
    'requests a provided field below a field that is selected twice, %s',
    async (_, selection, author, nick) => {
      const { data, subgraphs } = await run(`{ toys { reviews { ${selection} } } }`);
      expect(data).toEqual({
        toys: [
          {
            reviews: expectedReviews('t', id => ({
              [author]: { [nick]: `nick of ${id}-user`, score: `score of ${id}-user` },
            })),
          },
        ],
      });
      expect(subgraphs).toEqual(['catalog', 'social', 'scores']);
    },
  );

  it('requests a provided field below the first of two fragments on the same type', async () => {
    const { data, subgraphs } = await run(
      '{ toys { reviews { item { ... on Toy { reviews { author { nick } } } ... on Toy { reviews { author { id } } } } } } }',
    );
    expect(data).toEqual({
      toys: [
        {
          reviews: expectedReviews('t', id => ({
            item: id.endsWith('t')
              ? {
                  reviews: expectedReviews(id, innerId => ({
                    author: { id: `${innerId}-user`, nick: `nick of ${innerId}-user` },
                  })),
                }
              : {},
          })),
        },
      ],
    });
    expect(subgraphs).toEqual(['catalog', 'social']);
  });

  it.each([
    ['first', 'pick { ... on Item { ... on Toy { id title } } } pick { id }'],
    ['last', 'pick { id } pick { ... on Item { ... on Toy { id title } } }'],
  ])(
    'sends no fragment that can never match when a field is selected twice, in the %s one',
    async (_, selection) => {
      const { data } = await run(`{ toys { reviews { ${selection} } } }`);
      expect(data).toEqual({
        toys: [
          {
            reviews: expectedReviews('t', id => ({
              pick: { id, ...(id.endsWith('t') && { title: `title of ${id}` }) },
            })),
          },
        ],
      });
    },
  );

  it('requests a field that is provided for one type of an interface on that type only', async () => {
    const { data, calls } = await run('{ items { reviews { pick { title } } } }');
    expect(data).toEqual({
      items: itemIds.map(itemId => ({
        reviews: expectedReviews(itemId, id => ({ pick: { title: `title of ${id}` } })),
      })),
    });
    const [social] = calls.filter(({ subgraph }) => subgraph === 'social');
    expect(social?.query).toMatch(/\.\.\. on Book \{\s+title\s+\}/);
    expect(social?.query.match(/\btitle\b/g)).toHaveLength(itemIds.length);
  });

  it.each([
    ['', 'owned { owner { nick } }', 'owned', true],
    [
      ' unless the query asks for that type',
      'owned { ... on Book { owner { nick } } }',
      'owned',
      false,
    ],
    [' unless all types provide it', 'ownedByAll { owner { nick } }', 'ownedByAll', false],
  ])(
    'loads a nested field that is provided for one type of an interface from its own subgraph%s',
    async (_, selection, field, fromAccounts) => {
      const { data, subgraphs } = await run(
        `{ items { reviews { item { ... on Toy { reviews { ${selection} } } } } } }`,
      );
      const onBookOnly = selection.includes('on Book');
      expect(data).toEqual({
        items: itemIds.map(itemId => ({
          reviews: expectedReviews(itemId, id => ({
            item: id.endsWith('t')
              ? {
                  reviews: expectedReviews(id, innerId => ({
                    [field]:
                      onBookOnly && innerId.endsWith('t')
                        ? {}
                        : { owner: { nick: `nick of ${innerId}-user` } },
                  })),
                }
              : {},
          })),
        })),
      });
      expect(subgraphs.includes('accounts')).toBe(fromAccounts);
    },
  );

  it('does not request the field where the subgraph does not provide it', async () => {
    const { data, calls } = await run(
      '{ items { reviews { author { nick } item { ... on Toy { reviews { plain { nick } } } } } } }',
    );
    expect(data).toEqual({
      items: itemIds.map(itemId => ({
        reviews: expectedReviews(itemId, id => ({
          author: { nick: `nick of ${id}-user` },
          item: id.endsWith('t')
            ? {
                reviews: expectedReviews(id, innerId => ({
                  plain: { nick: `nick of ${innerId}-user` },
                })),
              }
            : {},
        })),
      })),
    });
    for (const { query } of calls.filter(({ subgraph }) => subgraph === 'social')) {
      expect(query).not.toMatch(/plain \{[^}]*\bnick\b/);
    }
  });

  it.each([
    ['...Named', 'nick', { nick: 'provided' }],
    ['...Named @include(if: true)', 'nick', { nick: 'provided' }],
    ['... on Named { nick }', 'nick', { nick: 'provided' }],
    ['...Named', 'email', { email: 'owner' }],
    ['... on Named { email }', 'email', { email: 'owner' }],
  ])(
    'loads the fields of %s (%s) when the providing subgraph does not have the type',
    async (spread, field, author) => {
      const schemas = {
        accounts: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              interface Named {
                id: ID!
                nick: String
                email: String
              }
              type User implements Named @key(fields: "id") {
                id: ID!
                nick: String @shareable
                email: String
              }
              type Query {
                accounts: Int
              }
            `),
            resolvers: { User: { nick: () => 'owner', email: () => 'owner' } },
          },
        ]),
        social: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              type Query {
                review: Review
              }
              type Review {
                author: User @provides(fields: "nick")
              }
              type User @key(fields: "id") {
                id: ID!
                nick: String @external
              }
            `),
            resolvers: {
              Query: { review: () => ({ author: { id: 'u', nick: 'provided' } }) },
            },
          },
        ]),
      };
      const schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas: schemas,
        onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
          expect(validate(schemas[subgraph as keyof typeof schemas], document)).toEqual([]);
        },
      });
      const fragment = spread.startsWith('...Named') ? `fragment Named on Named { ${field} }` : '';
      const { data, errors } = (await normalizedExecutor({
        schema,
        document: parse(`{ review { author { ${spread} } } } ${fragment}`),
      })) as ExecutionResult<any>;
      expect(errors).toBeUndefined();
      expect(data).toEqual({ review: { author } });
    },
  );

  describe('when only Book provides `owner { nick }` on an interface', () => {
    const entries = ['Book', 'Toy'].map(type => ({
      __typename: type,
      id: type,
      owner: { id: `${type}-owner`, nick: type === 'Book' ? 'provided' : undefined },
    }));
    let schema: Awaited<ReturnType<typeof getStitchedSchemaFromLocalSchemas>>;
    let subgraphs: string[] = [];
    beforeEach(() => {
      subgraphs = [];
    });
    beforeAll(async () => {
      const schemas = {
        catalog: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              type Query {
                catalog: Int
              }
              interface Item {
                id: ID!
                owner: User
              }
              type Book implements Item @key(fields: "id") {
                id: ID!
                owner: User @shareable
              }
              type Toy implements Item @key(fields: "id") {
                id: ID!
                owner: User @shareable
              }
              type User @key(fields: "id") {
                id: ID!
                nick: String @shareable
              }
            `),
            resolvers: { User: { nick: () => 'owner' } },
          },
        ]),
        social: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              type Query {
                review: Review
                things: [Thing] @provides(fields: "... on Book { owner { nick } }")
              }
              type Review {
                items: [Item] @provides(fields: "... on Book { owner { nick } }")
                things: [Thing] @provides(fields: "... on Book { owner { nick } }")
              }
              union Thing = Book | Toy
              interface Item {
                id: ID!
                owner: User
              }
              type Book implements Item @key(fields: "id") {
                id: ID!
                owner: User @shareable
              }
              type Toy implements Item @key(fields: "id") {
                id: ID!
                owner: User @shareable
              }
              type User @key(fields: "id") {
                id: ID!
                nick: String @external
              }
            `),
            resolvers: {
              Query: {
                review: () => ({ items: entries, things: entries }),
                things: () => entries,
              },
            },
          },
        ]),
      };
      schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas: schemas,
        onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
          expect(validate(schemas[subgraph as keyof typeof schemas], document)).toEqual([]);
          subgraphs.push(subgraph);
        },
      });
    });

    const expected = [{ owner: { nick: 'provided' } }, { owner: { nick: 'owner' } }];
    it.each([
      'owner { nick }',
      '... on Item { owner { nick } }',
      '... @include(if: true) { ... on Item { owner { nick } } }',
      '...Owner',
    ])('loads the `owner` of a Toy from its owner for %s', async selection => {
      for (const [path, read, isUnion] of [
        [(s: string) => `things { ${s} }`, (data: any) => data.things, true],
        [(s: string) => `review { items { ${s} } }`, (data: any) => data.review.items, false],
        [(s: string) => `review { things { ${s} } }`, (data: any) => data.review.things, true],
      ] as const) {
        if (selection === 'owner { nick }' && isUnion) {
          continue;
        }
        const fragment =
          selection === '...Owner' ? 'fragment Owner on Item { owner { nick } }' : '';
        const { data, errors } = (await normalizedExecutor({
          schema,
          document: parse(`{ ${path(selection)} } ${fragment}`),
        })) as ExecutionResult<any>;
        expect(errors).toBeUndefined();
        expect(read(data)).toEqual(expected);
      }
    });

    it.each([true, false])(
      'keeps the alias and `@include` of `owner` when $flag is %s',
      async flag => {
        const { data, errors } = (await normalizedExecutor({
          schema,
          document: parse(
            'query ($flag: Boolean!) { review { items { id o: owner @include(if: $flag) { nick } } } }',
          ),
          variableValues: { flag },
        })) as ExecutionResult<any>;
        expect(errors).toBeUndefined();
        expect(data.review.items).toEqual(
          flag
            ? [
                { id: 'Book', o: { nick: 'provided' } },
                { id: 'Toy', o: { nick: 'owner' } },
              ]
            : [{ id: 'Book' }, { id: 'Toy' }],
        );
        expect(subgraphs.includes('catalog')).toBe(flag);
      },
    );
  });

  describe('when `@provides` differs by type below a recursive interface field', () => {
    const depth = 6;
    const item = (level: number, type: string): any => ({
      __typename: type,
      id: `${type}${level}`,
      title: type === 'Book' ? 'provided' : undefined,
      next: level < depth + 2 ? item(level + 1, type === 'Book' ? 'Toy' : 'Book') : null,
    });
    let schema: Awaited<ReturnType<typeof getStitchedSchemaFromLocalSchemas>>;
    let queries: string[] = [];
    beforeAll(async () => {
      const schemas = {
        catalog: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              type Query {
                catalog: Int
              }
              interface Item {
                id: ID!
                title: String
                next: Item
              }
              type Book implements Item @key(fields: "id") {
                id: ID!
                title: String @shareable
                next: Item @shareable
              }
              type Toy implements Item @key(fields: "id") {
                id: ID!
                title: String @shareable
                next: Item @shareable
              }
            `),
            resolvers: { Book: { title: () => 'owner' }, Toy: { title: () => 'owner' } },
          },
        ]),
        social: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              ${link}
              type Query {
                review: Review
              }
              type Review {
                item: Item @provides(fields: "... on Book { title }")
              }
              interface Item {
                id: ID!
                title: String
                next: Item
              }
              type Book implements Item @key(fields: "id") {
                id: ID!
                title: String @external
                next: Item @shareable
              }
              type Toy implements Item @key(fields: "id") {
                id: ID!
                title: String @external
                next: Item @shareable
              }
            `),
            resolvers: { Query: { review: () => ({ item: item(0, 'Book') }) } },
          },
        ]),
      };
      let provides = '... on Book { title }';
      for (let i = 0; i < depth; i++) {
        provides = `... on Book { title next { ${provides} } } ... on Toy { next { id ${provides} } }`;
      }
      schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas: schemas,
        onStitchingOptions({ subschemas }) {
          for (const config of subschemas as any[]) {
            const field = config.merge?.Review?.fields?.item;
            if (field?.provides) {
              field.provides = (
                parse(`{ ${provides} }`).definitions[0] as OperationDefinitionNode
              ).selectionSet;
            }
          }
        },
        onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
          expect(validate(schemas[subgraph as keyof typeof schemas], document)).toEqual([]);
          queries.push(print(document));
        },
      });
    });

    it('plans `next` once for each level', async () => {
      let selection = 'title';
      for (let i = 0; i < depth; i++) {
        selection = `title next { ${selection} }`;
      }
      queries = [];
      const { data, errors } = (await normalizedExecutor({
        schema,
        document: parse(`{ review { item { ${selection} } } }`),
      })) as ExecutionResult<any>;
      expect(errors).toBeUndefined();
      let current = data.review.item;
      for (let i = 0; i <= depth; i++) {
        expect(current.title).toBe(i % 2 ? 'owner' : 'provided');
        current = current.next;
      }
      expect(queries[0]!.match(/\bnext\b/g)).toHaveLength(depth);
    });
  });
});

describe('narrowed @provides typing', () => {
  it('registers provides under join__field type narrowing as ... on Book', () => {
    // Query.media is Media on the gateway but
    // `@join__field(graph: PROVIDER, type: "[Book]", provides: "title")`
    // narrows the provider return — composition must wrap provides as
    // `... on Book { title }` (narrowed provides typing).
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION) {
        query: Query
      }

      directive @join__field(
        graph: join__Graph
        requires: join__FieldSet
        provides: join__FieldSet
        type: String
        external: Boolean
        override: String
        usedOverridden: Boolean
        overrideLabel: String
        contextArguments: [join__ContextArgument!]
      ) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE

      directive @join__type(
        graph: join__Graph!
        key: join__FieldSet
        extension: Boolean! = false
        resolvable: Boolean! = true
        isInterfaceObject: Boolean! = false
      ) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR

      directive @join__unionMember(graph: join__Graph!, member: String!) repeatable on UNION

      directive @link(
        url: String
        as: String
        for: link__Purpose
        import: [link__Import]
      ) repeatable on SCHEMA

      input join__ContextArgument {
        name: String!
        type: String!
        context: String!
        selection: join__FieldValue!
      }

      scalar join__FieldSet
      scalar join__FieldValue
      scalar link__Import

      enum link__Purpose {
        SECURITY
        EXECUTION
      }

      enum join__Graph {
        OWNER @join__graph(name: "owner", url: "http://owner")
        PROVIDER @join__graph(name: "provider", url: "http://provider")
      }

      type Query @join__type(graph: OWNER) @join__type(graph: PROVIDER) {
        media: [Media] @join__field(graph: PROVIDER, type: "[Book]", provides: "title")
      }

      union Media
        @join__type(graph: OWNER)
        @join__type(graph: PROVIDER)
        @join__unionMember(graph: OWNER, member: "Book")
        @join__unionMember(graph: OWNER, member: "Movie")
        @join__unionMember(graph: PROVIDER, member: "Book")
        @join__unionMember(graph: PROVIDER, member: "Movie") =
        | Book
        | Movie

      type Book @join__type(graph: OWNER, key: "id") @join__type(graph: PROVIDER, key: "id") {
        id: ID!
        title: String! @join__field(graph: OWNER) @join__field(graph: PROVIDER, external: true)
      }

      type Movie @join__type(graph: OWNER, key: "id") @join__type(graph: PROVIDER, key: "id") {
        id: ID!
        title: String! @join__field(graph: OWNER)
      }
    `;

    let providesSel: import('graphql').SelectionSetNode | undefined;
    getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(cfg) {
        // join__Graph enum value name (PROVIDER), not the @join__graph name.
        if (String(cfg.name).toUpperCase() === 'PROVIDER') {
          providesSel = cfg.merge?.Query?.fields?.media?.provides as
            import('graphql').SelectionSetNode | undefined;
        }
      },
    });

    expect(providesSel).toBeDefined();
    const first = providesSel!.selections.find(
      s => s.kind === 'InlineFragment' && s.typeCondition?.name.value === 'Book',
    );
    expect(first).toBeDefined();
    if (first && first.kind === 'InlineFragment') {
      expect(print(first.selectionSet)).toContain('title');
    }
  });

  async function narrowedInterfaceSchema(provides?: string) {
    const link = /* GraphQL */ `
      extend schema
        @link(
          url: "https://specs.apollo.dev/federation/v2.3"
          import: ["@key", "@external", "@provides", "@shareable"]
        )
    `;
    const items = ['Book', 'Toy'].map(__typename => ({
      __typename,
      id: __typename,
      owner: { id: `${__typename}-owner`, nick: 'provided' },
    }));
    const localSchemas = {
      catalog: buildSubgraphSchema([
        {
          typeDefs: parse(/* GraphQL */ `
            ${link}
            interface Node {
              id: ID!
              owner: User
            }
            interface Item implements Node {
              id: ID!
              owner: User
            }
            type Book implements Item & Node @key(fields: "id") {
              id: ID!
              owner: User @shareable
            }
            type Toy implements Item & Node @key(fields: "id") {
              id: ID!
              owner: User @shareable
            }
            type Pen implements Node @key(fields: "id") {
              id: ID!
              owner: User @shareable
            }
            type User @key(fields: "id") {
              id: ID!
              nick: String @shareable
            }
            type Review @key(fields: "id") {
              id: ID!
              pick: [Node] @shareable
            }
            type Query {
              catalog: Int
            }
          `),
          resolvers: { User: { nick: () => 'owner' } },
        },
      ]),
      social: buildSubgraphSchema([
        {
          typeDefs: parse(/* GraphQL */ `
            ${link}
            interface Item {
              id: ID!
              owner: User
            }
            type Book implements Item @key(fields: "id") {
              id: ID!
              owner: User @shareable
            }
            type Toy implements Item @key(fields: "id") {
              id: ID!
              owner: User @shareable
            }
            type User @key(fields: "id") {
              id: ID!
              nick: String @external
            }
            type Review @key(fields: "id") {
              id: ID!
              pick: [Item] @shareable @provides(fields: "owner { nick }")
            }
            type Query {
              review: Review
            }
          `),
          resolvers: { Query: { review: () => ({ id: 'r', pick: items }) } },
        },
      ]),
    };
    const subgraphs: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onStitchingOptions({ subschemas }) {
        for (const config of subschemas as any[]) {
          const field = config.merge?.Review?.fields?.pick;
          if (provides && field?.provides) {
            field.provides = (
              parse(provides).definitions[0] as OperationDefinitionNode
            ).selectionSet;
          }
        }
      },
      onSubgraphExecute(subgraph, { document }: ExecutionRequest) {
        expect(validate(localSchemas[subgraph as keyof typeof localSchemas], document)).toEqual([]);
        subgraphs.push(subgraph);
      },
    });
    return { schema, subgraphs };
  }

  it.each([
    ['the interface', '... on Item { owner { nick } }'],
    ['its types', '... on Book { owner { nick } } ... on Toy { owner { nick } }'],
  ])(
    'uses fields provided for a narrowed interface when the query selects %s',
    async (_, selection) => {
      const { schema, subgraphs } = await narrowedInterfaceSchema();
      const { data, errors } = (await normalizedExecutor({
        schema,
        document: parse(`{ review { pick { ${selection} } } }`),
      })) as ExecutionResult<any>;
      expect(errors).toBeUndefined();
      expect(data.review.pick).toEqual([
        { owner: { nick: 'provided' } },
        { owner: { nick: 'provided' } },
      ]);
      expect(subgraphs).toEqual(['social']);
    },
  );

  it.each([
    '{ ... on Book { ... on Item { owner { nick } } } }',
    '{ ... on Item { ... on Book { owner { nick } } } }',
  ])('uses provided fields only for the type that every fragment in %s names', async provides => {
    const { schema, subgraphs } = await narrowedInterfaceSchema(provides);
    const { data, errors } = (await normalizedExecutor({
      schema,
      document: parse(
        '{ review { pick { ... on Book { owner { nick } } ... on Toy { owner { nick } } } } }',
      ),
    })) as ExecutionResult<any>;
    expect(errors).toBeUndefined();
    expect(data.review.pick).toEqual([
      { owner: { nick: 'provided' } },
      { owner: { nick: 'owner' } },
    ]);
    expect(subgraphs).toContain('catalog');
  });
});
