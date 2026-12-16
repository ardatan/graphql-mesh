import { parse, print } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { deferComputedFieldsTransformer } from '../src/subschemaConfigTransforms/deferComputedFieldsTransform.js';

type TransformLike = {
  transformRequest: (
    req: { document: any; variables?: Record<string, any> },
    ctx: {
      fieldName: string;
      skipTypeMerging?: boolean;
      args?: Record<string, any>;
    },
  ) => { document: any };
};

function productDoc(productSelections: string) {
  return parse(/* GraphQL */ `
    {
      product {
        ${productSelections}
      }
    }
  `);
}

describe('deferComputedFieldsTransformer', () => {
  it('injects nested merge-key selections when stripping computed fields', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Organization {
          id: ID!
        }
        type Product {
          organization: Organization
          shippingEstimate: Int
        }
        type Query {
          product: Product
          productByOrg(id: ID!): Product
        }
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ organization { id } }',
          fieldName: 'productByOrg',
          fields: {
            shippingEstimate: {
              selectionSet: '{ organization { id } }',
              computed: true,
            },
          },
        },
      },
    });
    expect(config?.transforms?.length).toBe(1);
    const transform = config!.transforms![0] as TransformLike;
    const result = transform.transformRequest(
      { document: productDoc('shippingEstimate') },
      { fieldName: 'product' },
    );
    const hasOrgId = (sels: readonly any[]): boolean => {
      for (const s of sels) {
        if (s.kind === 'Field' && s.name?.value === 'organization' && s.selectionSet) {
          return s.selectionSet.selections.some(
            (c: any) => c.kind === 'Field' && c.name?.value === 'id' && c.alias == null,
          );
        }
        if (s.selectionSet && hasOrgId(s.selectionSet.selections)) {
          return true;
        }
      }
      return false;
    };
    const op = result.document.definitions.find((d: any) => d.kind === 'OperationDefinition');
    const productSels =
      op?.selectionSet?.selections?.find((s: any) => s.name?.value === 'product')?.selectionSet
        ?.selections ?? [];
    expect(hasOrgId(productSels)).toBe(true);
    expect(print(result.document)).not.toContain('shippingEstimate');
  });

  it('merges nested merge-key children into an already-selected parent field', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Organization {
          id: ID!
          name: String
        }
        type Product {
          organization: Organization
          shippingEstimate: Int
        }
        type Query {
          product: Product
          productByOrg(id: ID!): Product
        }
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ organization { id } }',
          fieldName: 'productByOrg',
          fields: {
            shippingEstimate: {
              selectionSet: '{ organization { id } }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const result = transform.transformRequest(
      { document: productDoc('organization { name } shippingEstimate') },
      { fieldName: 'product' },
    );
    const printed = print(result.document);
    expect(printed).toContain('name');
    expect(printed).not.toContain('shippingEstimate');
    const hasOrgIdAndName = (sels: readonly any[]): boolean => {
      for (const s of sels) {
        if (s.kind === 'Field' && s.name?.value === 'organization' && s.selectionSet) {
          const names = s.selectionSet.selections
            .filter((c: any) => c.kind === 'Field')
            .map((c: any) => c.name?.value);
          return names.includes('id') && names.includes('name');
        }
        if (s.selectionSet && hasOrgIdAndName(s.selectionSet.selections)) {
          return true;
        }
      }
      return false;
    };
    const op = result.document.definitions.find((d: any) => d.kind === 'OperationDefinition');
    const productSels =
      op?.selectionSet?.selections?.find((s: any) => s.name?.value === 'product')?.selectionSet
        ?.selections ?? [];
    expect(hasOrgIdAndName(productSels)).toBe(true);
  });

  it('still defers computed fields when a client calls the merge entry field', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          price: Int
          weight: Int
          shippingEstimate: Int
        }
        type Query {
          _products(representations: [ID!]!): [Product]
        }
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ id }',
          fieldName: '_products',
          fields: {
            shippingEstimate: {
              selectionSet: '{ price weight }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const clientCall = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          {
            _products(representations: ["1"]) {
              shippingEstimate
            }
          }
        `),
      },
      { fieldName: '_products', skipTypeMerging: false },
    );
    expect(print(clientCall.document)).not.toContain('shippingEstimate');
    expect(print(clientCall.document)).toContain('id');

    const mergeNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          {
            _products(representations: ["1"]) {
              shippingEstimate
            }
          }
        `),
      },
      { fieldName: '_products', skipTypeMerging: true },
    );
    expect(print(mergeNode.document)).toContain('shippingEstimate');
  });

  it('on shared _entities merge nodes, strips computed fields nested under a different entity', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          reviews: [Review]
        }
        type Review {
          id: ID!
          product: Product
        }
        type Product {
          upc: ID!
          unitsInStock: Int
          acceptsNewReviews: Boolean
        }
        union _Entity = User | Product | Review
        type Query {
          _entities(representations: [_Any!]!): [_Entity]!
        }
        scalar _Any
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        User: {
          selectionSet: '{ id }',
          fieldName: '_entities',
        },
        Review: {
          selectionSet: '{ id }',
          fieldName: '_entities',
        },
        Product: {
          selectionSet: '{ upc }',
          fieldName: '_entities',
          fields: {
            acceptsNewReviews: {
              selectionSet: '{ unitsInStock }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;

    const userNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          query ($representations: [_Any!]!) {
            _entities(representations: $representations) {
              ... on User {
                id
                reviews {
                  product {
                    upc
                    acceptsNewReviews
                  }
                }
              }
            }
          }
        `),
        variables: { representations: [{ __typename: 'User', id: '1' }] },
      },
      {
        fieldName: '_entities',
        skipTypeMerging: true,
        args: { representations: [{ __typename: 'User', id: '1' }] },
      },
    );
    const userPrinted = print(userNode.document);
    expect(userPrinted).toContain('upc');
    expect(userPrinted).not.toContain('acceptsNewReviews');

    const productNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          query ($representations: [_Any!]!) {
            _entities(representations: $representations) {
              ... on Product {
                upc
                acceptsNewReviews
              }
            }
          }
        `),
        variables: {
          representations: [{ __typename: 'Product', upc: '1', unitsInStock: 7 }],
        },
      },
      {
        fieldName: '_entities',
        skipTypeMerging: true,
        args: {
          representations: [{ __typename: 'Product', upc: '1', unitsInStock: 7 }],
        },
      },
    );
    expect(print(productNode.document)).toContain('acceptsNewReviews');
  });

  it('keeps computed fields on a dedicated merge node even when other args carry typenames', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          price: Int
          weight: Int
          shippingEstimate: Int
        }
        type Query {
          _products(keys: [ID!]!, filters: [_Any!]): [Product]
        }
        scalar _Any
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ id }',
          fieldName: '_products',
          fields: {
            shippingEstimate: {
              selectionSet: '{ price weight }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const mergeNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          {
            _products(keys: ["1"], filters: [{ __typename: "Other" }]) {
              shippingEstimate
            }
          }
        `),
      },
      {
        fieldName: '_products',
        skipTypeMerging: true,
        args: {
          keys: ['1'],
          filters: [{ __typename: 'Other' }],
        },
      },
    );
    expect(print(mergeNode.document)).toContain('shippingEstimate');
  });

  it('preserves computed fields on concretes that inherit an interface merge entry', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          upc: ID!
          price: Int
        }
        type Book implements Product {
          upc: ID!
          weight: Int
          price: Int
        }
        type Query {
          _products(keys: [ID!]!): [Product]
        }
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ upc }',
          fieldName: '_products',
          fields: {
            price: {
              selectionSet: '{ weight }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const mergeNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          {
            _products(keys: ["1"]) {
              ... on Book {
                price
              }
            }
          }
        `),
      },
      {
        fieldName: '_products',
        skipTypeMerging: true,
        args: { keys: ['1'] },
      },
    );
    // Book inherits Product's merge entry; price must stay on this node.
    expect(print(mergeNode.document)).toContain('price');
  });

  it('on shared _nodes nodes, preserves Product-conditioned computed fields for a Book representation', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          upc: ID!
          price: Int
        }
        type Book implements Product {
          upc: ID!
          weight: Int
          price: Int
        }
        type User {
          id: ID!
        }
        union _Entity = Book | User
        type Query {
          _nodes(representations: [_Any!]!): [_Entity]!
        }
        scalar _Any
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ upc }',
          fieldName: '_nodes',
          fields: {
            price: {
              selectionSet: '{ weight }',
              computed: true,
            },
          },
        },
        User: {
          selectionSet: '{ id }',
          fieldName: '_nodes',
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const bookNode = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          query ($representations: [_Any!]!) {
            _nodes(representations: $representations) {
              ... on Product {
                upc
                price
              }
            }
          }
        `),
        variables: {
          representations: [{ __typename: 'Book', upc: '1', weight: 2 }],
        },
      },
      {
        fieldName: '_nodes',
        skipTypeMerging: true,
        args: {
          representations: [{ __typename: 'Book', upc: '1', weight: 2 }],
        },
      },
    );
    // Book representation must keep Product-conditioned computed price.
    expect(print(bookNode.document)).toContain('price');
  });

  it('does not treat an aliased key field as the literal merge key', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          shippingEstimate: Int
        }
        type Query {
          product: Product
          productById(id: ID!): Product
        }
      `,
    });
    const [config] = deferComputedFieldsTransformer({
      schema,
      merge: {
        Product: {
          selectionSet: '{ id }',
          fieldName: 'productById',
          fields: {
            shippingEstimate: {
              selectionSet: '{ id }',
              computed: true,
            },
          },
        },
      },
    });
    const transform = config!.transforms![0] as TransformLike;
    const result = transform.transformRequest(
      {
        document: parse(/* GraphQL */ `
          {
            product {
              aliasId: id
              shippingEstimate
            }
          }
        `),
      },
      { fieldName: 'product' },
    );
    const printed = print(result.document);
    expect(printed).toContain('aliasId');
    // Unaliased `id` merge key must still be injected (not only `aliasId: id`).
    const hasUnaliasedId = (sels: readonly any[]): boolean => {
      for (const s of sels) {
        if (s.kind === 'Field' && s.name?.value === 'id' && s.alias == null) {
          return true;
        }
        if (s.selectionSet && hasUnaliasedId(s.selectionSet.selections)) {
          return true;
        }
      }
      return false;
    };
    const op = result.document.definitions.find((d: any) => d.kind === 'OperationDefinition');
    expect(hasUnaliasedId(op?.selectionSet?.selections ?? [])).toBe(true);
    expect(printed).not.toContain('shippingEstimate');
  });
});
