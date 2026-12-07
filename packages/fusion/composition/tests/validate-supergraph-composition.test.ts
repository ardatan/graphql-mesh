import { parse, type GraphQLError } from 'graphql';
import { composeAnnotatedSubgraphs, validateSupergraphSdl } from '../src/index.js';
import {
  collectResolveToLike,
  collectResolveToRaw,
  validateResolveToDirectives,
} from '../src/validate/resolve-to.js';

describe('shared supergraph validation', () => {
  it('validates Federation @lookup and supergraph @merge/@resolveTo in composeAnnotatedSubgraphs', () => {
    const badLookup = composeAnnotatedSubgraphs([
      {
        name: 'products',
        url: 'http://products/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key"])
            @link(
              url: "https://graphql.github.io/graphql-federation-spec/v0.0"
              import: ["@lookup"]
            )
          directive @lookup on FIELD_DEFINITION
          extend type Query {
            products(id: ID!): [Product] @lookup
          }
          type Product @key(fields: "id") {
            id: ID!
          }
        `),
      },
    ]);
    expect(badLookup.supergraphSdl).toBeUndefined();
    expect(badLookup.errors?.some(e => e.message.includes('not a list'))).toBe(true);

    const badMerge = composeAnnotatedSubgraphs([
      {
        name: 'products',
        url: 'http://products/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.6"
              import: ["@key", "@composeDirective"]
            )
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
            @composeDirective(name: "@merge")
          directive @merge(
            subgraph: String
            keyField: String
            keyArg: String
          ) repeatable on FIELD_DEFINITION
          type Query {
            product(id: ID!): Product
              @merge(subgraph: "products", keyField: "id", keyArg: "missing")
          }
          type Product @key(fields: "id") {
            id: ID!
          }
        `),
      },
    ]);
    expect(badMerge.supergraphSdl).toBeUndefined();
    expect(
      badMerge.errors?.some(e => e.message.includes('references unknown argument missing')),
    ).toBe(true);

    const badResolveTo = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
            @composeDirective(name: "@resolveTo")
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            keyField: String
            keysArg: String
          ) on FIELD_DEFINITION
          type Query {
            books: [Book]
          }
          type Book {
            authorId: ID!
            author: String
              @resolveTo(
                sourceName: "missingSubgraph"
                sourceTypeName: "Query"
                sourceFieldName: "author"
              )
          }
        `),
      },
    ]);
    expect(badResolveTo.supergraphSdl).toBeUndefined();
    expect(
      badResolveTo.errors?.some(e =>
        e.message.includes('references unknown subgraph missingSubgraph'),
      ),
    ).toBe(true);
  });

  const resolveToSdl = (resolveToArgs: string) => /* GraphQL */ `
    extend schema
      @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
      @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
      @composeDirective(name: "@resolveTo")
    directive @resolveTo(
      sourceName: String
      sourceTypeName: String
      sourceFieldName: String
    ) on FIELD_DEFINITION
    type Query {
      books: [Book]
    }
    type Book {
      authorId: ID!
      author: String @resolveTo(${resolveToArgs})
    }
  `;

  it('rejects a non-PubSub @resolveTo without sourceFieldName', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(resolveToSdl('sourceName: "books", sourceTypeName: "Query"')),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(result.errors?.some(e => e.message.includes('to have a sourceFieldName argument'))).toBe(
      true,
    );
  });

  it('rejects a non-PubSub @resolveTo without sourceTypeName', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(resolveToSdl('sourceName: "books", sourceFieldName: "author"')),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(result.errors?.some(e => e.message.includes('to have a sourceTypeName argument'))).toBe(
      true,
    );
  });

  it('allows string sourceArgs JSONSelection and rejects non-plain-object legacy sourceArgs', () => {
    const direct = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
            @composeDirective(name: "@resolveTo")
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            sourceArgs: String
          ) on FIELD_DEFINITION
          type Query {
            books: [Book]
            author(id: ID!): String
          }
          type Book {
            authorId: ID!
            author: String
              @resolveTo(
                sourceName: "books"
                sourceTypeName: "Query"
                sourceFieldName: "author"
                sourceArgs: "id: $this.authorId"
              )
          }
        `),
      },
    ]);
    expect(direct.supergraphSdl).toBeDefined();
    expect(direct.errors).toBeUndefined();

    const errors: GraphQLError[] = [];
    validateResolveToDirectives({
      errors,
      locationLabel: 'Book.author',
      resolveToDirectives: collectResolveToLike({
        join__directive: [
          {
            name: 'resolveTo',
            args: {
              sourceName: 'books',
              sourceTypeName: 'Query',
              sourceFieldName: 'author',
              sourceArgs: ['invalid'],
            },
          },
        ],
      }),
      subgraphs: [
        {
          name: 'books',
          typeDefs: parse(/* GraphQL */ `
            type Query {
              author(id: ID!): String
            }
          `),
        },
      ],
    });
    expect(errors.some(e => e.message.includes('sourceArgs that is not a plain object'))).toBe(
      true,
    );
  });

  it('rejects join__directive resolveTo that sets both result and resultSelection', () => {
    const errors: GraphQLError[] = [];
    validateResolveToDirectives({
      errors,
      locationLabel: 'Book.author',
      resolveToDirectives: collectResolveToLike({
        join__directive: [
          {
            name: 'resolveTo',
            args: {
              sourceName: 'books',
              sourceTypeName: 'Query',
              sourceFieldName: 'author',
              result: 'items.0',
              resultSelection: 'name: displayName',
            },
          },
        ],
      }),
      subgraphs: [
        {
          name: 'books',
          typeDefs: parse(/* GraphQL */ `
            type Query {
              author: String
            }
          `),
        },
      ],
    });
    expect(errors.some(e => e.message.includes('both resultSelection and result'))).toBe(true);
  });

  it('rejects batch @resolveTo keysArg whose root is not a source field argument', () => {
    const result = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
            @composeDirective(name: "@resolveTo")
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            keyField: String
            keysArg: String
          ) on FIELD_DEFINITION
          type Query {
            books: [Book]
            authors(ids: [ID!]!): [String]
          }
          type Book {
            authorId: ID!
            authors: [String]
              @resolveTo(
                sourceName: "books"
                sourceTypeName: "Query"
                sourceFieldName: "authors"
                keyField: "authorId"
                keysArg: "missing"
              )
          }
        `),
      },
    ]);
    expect(result.supergraphSdl).toBeUndefined();
    expect(
      result.errors?.some(e =>
        e.message.includes('references unknown argument missing in field authors'),
      ),
    ).toBe(true);
  });

  it('accepts short @resolveTo names (subgraph/coordinate/args) and rejects alias conflicts', () => {
    const shortOk = composeAnnotatedSubgraphs([
      {
        name: 'books',
        url: 'http://books/graphql',
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@resolveTo"])
            @composeDirective(name: "@resolveTo")
          scalar ResolveToSourceArgs
          directive @resolveTo(
            subgraph: String
            coordinate: String
            args: ResolveToSourceArgs
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            sourceArgs: ResolveToSourceArgs
          ) on FIELD_DEFINITION
          type Query {
            books: [Book]
            author(id: ID!): String
          }
          type Book {
            authorId: ID!
            author: String
              @resolveTo(subgraph: "books", coordinate: "Query.author", args: "id: $this.authorId")
          }
        `),
      },
    ]);
    expect(shortOk.errors).toBeUndefined();
    expect(shortOk.supergraphSdl).toBeDefined();

    const conflictErrors: GraphQLError[] = [];
    validateResolveToDirectives({
      errors: conflictErrors,
      locationLabel: 'field Book.author',
      resolveToDirectives: collectResolveToRaw({
        resolveTo: [
          {
            subgraph: 'books',
            sourceName: 'books',
            coordinate: 'Query.author',
          },
        ],
      }),
      subgraphs: [
        {
          name: 'books',
          typeDefs: parse(/* GraphQL */ `
            type Query {
              author(id: ID!): String
            }
          `),
        },
      ],
    });
    expect(
      conflictErrors.some(e => e.message.includes('sets both subgraph and sourceName; use one')),
    ).toBe(true);

    const badCoordinate: GraphQLError[] = [];
    validateResolveToDirectives({
      errors: badCoordinate,
      locationLabel: 'field Book.author',
      resolveToDirectives: collectResolveToRaw({
        resolveTo: [
          {
            subgraph: 'books',
            coordinate: 'Query.author(id:)',
          },
        ],
      }),
      subgraphs: [
        {
          name: 'books',
          typeDefs: parse(/* GraphQL */ `
            type Query {
              author(id: ID!): String
            }
          `),
        },
      ],
    });
    expect(
      badCoordinate.some(e =>
        e.message.includes('has invalid coordinate "Query.author(id:)"; expected Type.field'),
      ),
    ).toBe(true);
  });

  it('skips the supergraph @resolveTo check when skipSupergraphValidation is set', () => {
    const typeDefs = parse(
      resolveToSdl('sourceName: "placeholder", sourceTypeName: "Query", sourceFieldName: "author"'),
    );
    const subgraphs = [{ name: 'books', url: 'http://books/graphql', typeDefs }];
    expect(composeAnnotatedSubgraphs(subgraphs).errors).toBeDefined();
    const skipped = composeAnnotatedSubgraphs(subgraphs, { skipSupergraphValidation: true });
    expect(skipped.errors).toBeUndefined();
    expect(skipped.supergraphSdl).toBeDefined();
    expect(validateSupergraphSdl(skipped.supergraphSdl!, subgraphs)).not.toEqual([]);
  });

  it('accepts @merge keyArg dotted paths rooted at a field argument', () => {
    const mergeSdl = (keyArg: string) => /* GraphQL */ `
      extend schema
        @link(
          url: "https://specs.apollo.dev/federation/v2.6"
          import: ["@key", "@composeDirective"]
        )
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@merge"])
        @composeDirective(name: "@merge")
      directive @merge(
        subgraph: String
        keyField: String
        keyArg: String
      ) repeatable on FIELD_DEFINITION
      input ProductInput {
        id: ID!
      }
      type Query {
        product(input: ProductInput!): Product
          @merge(subgraph: "products", keyField: "id", keyArg: "${keyArg}")
      }
      type Product @key(fields: "id") {
        id: ID!
      }
    `;
    const compose = (keyArg: string) =>
      composeAnnotatedSubgraphs([
        { name: 'products', url: 'http://products/graphql', typeDefs: parse(mergeSdl(keyArg)) },
      ]);
    expect(compose('input.id').errors).toBeUndefined();
    const unknownRoot = compose('missing.id');
    expect(
      unknownRoot.errors?.some(e => e.message.includes('references unknown argument missing.id')),
    ).toBe(true);
  });
});
