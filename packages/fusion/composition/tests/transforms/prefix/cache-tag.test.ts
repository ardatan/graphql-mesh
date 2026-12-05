import { createPrefixTransform } from '@graphql-mesh/fusion-composition';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getDirectiveExtensions } from '@graphql-tools/utils';

describe('Prefix @cacheTag placeholders', () => {
  it('keeps {$args.*} and {$key.*} placeholders when types and root fields are prefixed', () => {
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
    const transform = createPrefixTransform({
      value: 'API_',
      includeRootOperations: true,
      includeTypes: true,
    });
    const newSchema = transform(taggedSchema, { name: 'API', schema: taggedSchema });
    const queryField = newSchema.getQueryType()!.getFields().API_product;
    const fieldDirs = getDirectiveExtensions(queryField, newSchema).cacheTag;
    expect(fieldDirs?.[0]?.format).toBe('product-{$args.sku}');
    const productType = newSchema.getType('API_Product')!;
    const typeDirs = getDirectiveExtensions(productType, newSchema).cacheTag;
    expect(typeDirs?.[0]?.format).toBe('product-{$key.sku}');
  });
});
