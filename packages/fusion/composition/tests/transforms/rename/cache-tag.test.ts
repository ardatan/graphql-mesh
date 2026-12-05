import { createRenameTransform } from '@graphql-mesh/fusion-composition';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getDirectiveExtensions } from '@graphql-tools/utils';

describe('Rename @cacheTag placeholders', () => {
  it('remaps {$args.*} and {$key.*} inside @cacheTag formats on rename', () => {
    const taggedSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @cacheTag(format: String!) repeatable on FIELD_DEFINITION | OBJECT
        type Query {
          product(sku: String!): Product @cacheTag(format: "product-{$args.sku}")
        }
        type Product @cacheTag(format: "product-{$key.sku}") {
          sku: String!
          name: String!
        }
      `,
    });
    const transform = createRenameTransform({
      renames: [
        {
          from: { type: 'Query', field: 'product', argument: 'sku' },
          to: { type: 'Query', field: 'product', argument: 'productSku' },
        },
        {
          from: { type: 'Product', field: 'sku' },
          to: { type: 'Product', field: 'productSku' },
        },
      ],
    });
    const newSchema = transform(taggedSchema, { name: 'TEST', schema: taggedSchema });
    const queryField = newSchema.getQueryType()!.getFields().product;
    const fieldDirs = getDirectiveExtensions(queryField, newSchema).cacheTag;
    expect(fieldDirs?.[0]?.format).toBe('product-{$args.productSku}');
    const productType = newSchema.getType('Product')!;
    const typeDirs = getDirectiveExtensions(productType, newSchema).cacheTag;
    expect(typeDirs?.[0]?.format).toBe('product-{$key.productSku}');
  });
});
