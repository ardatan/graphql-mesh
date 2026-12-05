import { parse } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { validateSupergraphSdl } from '../src/validate';

function makeSubgraph(name: string, sdl: string): ServiceDefinition {
  return { name, typeDefs: parse(sdl) };
}

describe('validateSupergraphSdl', () => {
  describe('@merge directive', () => {
    it('returns no errors for valid @merge directive', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
            name: String!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @merge(
          subgraph: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product @merge(subgraph: "Products") {
          id: ID!
          name: String!
        }
        type Query {
          product(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(0);
    });

    it('returns error when @merge references unknown subgraph', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @merge(
          subgraph: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product @merge(subgraph: "UnknownSubgraph") {
          id: ID!
        }
        type Query {
          product(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('references unknown subgraph UnknownSubgraph');
    });

    it('validates @merge on fields and join__directive(name: "merge")', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        enum join__Graph {
          PRODUCTS @join__graph(name: "Products", url: "")
        }
        directive @join__graph(name: String!, url: String!) on ENUM_VALUE
        directive @join__directive(
          graphs: [join__Graph!]
          name: String!
          args: join__DirectiveArguments
        ) repeatable on FIELD_DEFINITION
        scalar join__DirectiveArguments
        type Query {
          product(id: ID!): Product
            @join__directive(
              graphs: [PRODUCTS]
              name: "merge"
              args: { keyField: "id", keyArg: "id" }
            )
          bad(id: ID!): Product
            @join__directive(
              graphs: [PRODUCTS]
              name: "merge"
              args: { keyField: "id", keyArg: "missingArg" }
            )
        }
        type Product {
          id: ID!
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(errors.some(e => e.message.includes('unknown argument missingArg'))).toBe(true);
      expect(errors.some(e => e.message.includes('field Query.product'))).toBe(false);
    });
  });

  describe('@resolveTo directive', () => {
    it('returns no errors for valid @resolveTo directive', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
            name: String!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(sourceName: "Products", sourceTypeName: "Query", sourceFieldName: "product") {
          id: ID!
          name: String!
        }
        type Query {
          product(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(0);
    });

    it('returns error when @resolveTo references unknown subgraph', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(
            sourceName: "UnknownSubgraph"
            sourceTypeName: "Query"
            sourceFieldName: "product"
          ) {
          id: ID!
        }
        type Query {
          product(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('references unknown subgraph UnknownSubgraph');
    });

    it('returns error when @resolveTo references unknown type in subgraph', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(
            sourceName: "Products"
            sourceTypeName: "NonExistentType"
            sourceFieldName: "product"
          ) {
          id: ID!
        }
        type Query {
          product(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        'references unknown type NonExistentType in subgraph Products',
      );
    });

    it('returns error with suggestion when @resolveTo references unknown field', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            productById(id: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(
            sourceName: "Products"
            sourceTypeName: "Query"
            sourceFieldName: "productByI"
          ) {
          id: ID!
        }
        type Query {
          productById(id: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        'references unknown field productByI in subgraph Products',
      );
      expect(errors[0].message).toContain('Did you mean "productById"');
    });

    it('returns error with suggestion when @resolveTo references unknown argument', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            productById(productId: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      // sourceArgs must be typed as a custom scalar so it can hold an object value
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(
            sourceName: "Products"
            sourceTypeName: "Query"
            sourceFieldName: "productById"
            sourceArgs: { productI: "someValue" }
          ) {
          id: ID!
        }
        type Query {
          productById(productId: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        'references unknown argument productI in field productById of subgraph Products',
      );
      expect(errors[0].message).toContain('Did you mean "productId"');
    });

    it('returns no errors when @resolveTo sourceArgs match field arguments', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            productById(productId: ID!): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      // sourceArgs must be typed as a custom scalar so it can hold an object value
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on OBJECT | INTERFACE | UNION | ENUM | SCALAR | INPUT_OBJECT
        type Product
          @resolveTo(
            sourceName: "Products"
            sourceTypeName: "Query"
            sourceFieldName: "productById"
            sourceArgs: { productId: "someValue" }
          ) {
          id: ID!
        }
        type Query {
          productById(productId: ID!): Product
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(0);
    });

    it('returns no errors for pubsubTopic-only @resolveTo (subscription wiring)', () => {
      const subgraph = makeSubgraph(
        'API',
        /* GraphQL */ `
          type Query {
            todos: [String]
          }
          type Todo {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          pubsubTopic: String
          filterBy: String
        ) on FIELD_DEFINITION
        type Todo {
          id: ID!
        }
        type Subscription {
          todoAdded: Todo @resolveTo(pubsubTopic: "webhook:post:/webhooks/todo_added")
          todoUpdated(id: ID!): Todo
            @resolveTo(
              pubsubTopic: "webhook:post:/webhooks/todo_updated"
              filterBy: "root.id === args.id"
            )
        }
        type Query {
          todos: [String]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(0);
    });

    it('rejects @resolveTo with keyField without keysArg', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            authors(ids: [ID!]!): [Author]
          }
          type Author {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          keyField: String
          keysArg: String
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "authorId"
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        '@resolveTo on field Book.author specifies keyField without keysArg; batch @resolveTo requires both keyField and keysArg',
      );
    });

    it('rejects @resolveTo with keysArg without keyField', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            authors(ids: [ID!]!): [Author]
          }
          type Author {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          keyField: String
          keysArg: String
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keysArg: "ids"
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        '@resolveTo on field Book.author specifies keysArg without keyField; batch @resolveTo requires both keyField and keysArg',
      );
    });

    it('rejects @resolveTo with valueKeyField without keyField and keysArg', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            author(id: ID!): Author
          }
          type Author {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        '@resolveTo on field Book.author specifies valueKeyField without keyField and keysArg; valueKeyField requires a batch @resolveTo',
      );
    });

    it('rejects @resolveTo interpolation roots outside root, args, context, env, info', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!, tags: [String!]): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Order {
          productId: ID!
          product: Product
            @resolveTo(
              sourceName: "Products"
              sourceTypeName: "Query"
              sourceFieldName: "product"
              sourceArgs: { id: "{parent.productId}", tags: ["{headers.region}"] }
            )
        }
        type Product {
          id: ID!
        }
        type Query {
          orders: [Order]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(2);
      expect(errors[0].message).toContain(
        'uses unsupported interpolation root "parent" in sourceArgs.id (allowed roots: root, args, context, env, info, request)',
      );
      expect(errors[1].message).toContain(
        'uses unsupported interpolation root "headers" in sourceArgs.tags[0] (allowed roots: root, args, context, env, info, request)',
      );
    });

    it('accepts {$args.*} and {$env.*} in @resolveTo sourceArgs and rejects malformed {$args[...}', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!, region: String): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const validSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Product {
          id: ID!
        }
        type Query {
          lookup(productId: ID!): Product
            @resolveTo(
              sourceName: "Products"
              sourceTypeName: "Query"
              sourceFieldName: "product"
              sourceArgs: { id: "{$args.productId}", region: "{$env.REGION}" }
            )
        }
      `;
      expect(validateSupergraphSdl(validSdl, [subgraph])).toEqual([]);

      const malformedSdl = validSdl.replace('{$args.productId}', '{$args[bad}');
      const errors = validateSupergraphSdl(malformedSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('malformed args bracket expression "{$args[bad}"');
    });

    it('accepts {$this.*} and {$context.*} in @resolveTo sourceArgs and rejects malformed {$this[...}', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            author(id: ID!, locale: String): Author
          }
          type Author {
            id: ID!
          }
        `,
      );
      const validSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", locale: "{$context.locale}" }
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      expect(validateSupergraphSdl(validSdl, [subgraph])).toEqual([]);

      const malformedSdl = validSdl.replace('{$this.authorId}', '{$this[bad}');
      const errors = validateSupergraphSdl(malformedSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('malformed root bracket expression "{$this[bad}"');
    });

    it('accepts {$request.headers.*} in @resolveTo sourceArgs', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            author(id: ID!, tenant: String): Author
          }
          type Author {
            id: ID!
          }
        `,
      );
      const validSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", tenant: "{$request.headers.x-tenant->first}" }
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      expect(validateSupergraphSdl(validSdl, [subgraph])).toEqual([]);
    });

    it('accepts quoted-bracket args, arrays, numbers, booleans, and null in @resolveTo sourceArgs', () => {
      const subgraph = makeSubgraph(
        'Weather',
        /* GraphQL */ `
          type Query {
            forecast(
              lat: String
              days: Int
              active: Boolean
              cursor: String
              tags: [String!]
            ): Forecast
          }
          type Forecast {
            summary: String
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type City {
          latitude: String
          forecast(unit: String): Forecast
            @resolveTo(
              sourceName: "Weather"
              sourceTypeName: "Query"
              sourceFieldName: "forecast"
              sourceArgs: {
                lat: "{root.latitude}"
                days: 1
                active: true
                cursor: null
                tags: ["{args['unit']}", "daily"]
              }
            )
        }
        type Forecast {
          summary: String
        }
        type Query {
          cities: [City]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(0);
    });

    it('rejects malformed keysArg and bracket expressions in @resolveTo', () => {
      const subgraph = makeSubgraph(
        'Authors',
        /* GraphQL */ `
          type Query {
            authors(ids: [ID!]!, filter: String): [Author]
          }
          type Author {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          keyField: String
          keysArg: String
          additionalArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Book {
          authorId: ID!
          author(x: String): Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "authorId"
              keysArg: "ids[0"
              additionalArgs: { filter: "{args['x}" }
            )
        }
        type Author {
          id: ID!
        }
        type Query {
          books: [Book]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(2);
      expect(errors[0].message).toContain('has invalid keysArg path "ids[0"');
      expect(errors[1].message).toContain(
        'has malformed args bracket expression "{args[\'x}" in additionalArgs.filter',
      );
    });

    it('rejects unclosed brackets after dotted segments and accepts mixed bracket forms', () => {
      const subgraph = makeSubgraph(
        'Products',
        /* GraphQL */ `
          type Query {
            product(id: ID!, good: String, pointer: String): Product
          }
          type Product {
            id: ID!
          }
        `,
      );
      const supergraphSdl = /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        type Order {
          product(filter: String): Product
            @resolveTo(
              sourceName: "Products"
              sourceTypeName: "Query"
              sourceFieldName: "product"
              sourceArgs: {
                id: "{args['filter'].ids[}"
                good: "{args['filter'].ids[0]}"
                pointer: "{args['filter'].ids[0]#/name}"
              }
            )
        }
        type Product {
          id: ID!
        }
        type Query {
          orders: [Order]
        }
      `;
      const errors = validateSupergraphSdl(supergraphSdl, [subgraph]);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(
        'has malformed args bracket expression "{args[\'filter\'].ids[}" in sourceArgs.id',
      );
    });
  });
});
