import { buildSchema, parse, print } from 'graphql';
import { stripInjectedPubSubKeys } from '../../../src/backbone/execute/stripInjectedPubsubKeys.js';
import {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  encodePubSubPublishKeyAlias,
  injectPubSubPublishKeyFields,
  materializeInjectedPubSubKeys,
  projectPubSubKeyStub,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
} from '../../../src/backbone/plan/pubsubPublishKeys.js';

const federationKeySdl = /* GraphQL */ `
  directive @key(fields: String!) repeatable on OBJECT | INTERFACE
  directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

  interface Node {
    id: ID!
  }

  type Organization {
    id: ID!
    code: String!
    name: String!
  }

  type Product implements Node
    @key(fields: "id")
    @key(fields: "organization { id }")
    @key(fields: "organization { code }") {
    id: ID!
    name: String!
    organization: Organization!
    meta: JSON
  }

  type Product_ @key(fields: "id") {
    id: ID!
    name: String!
  }

  type User implements Node @key(fields: "id") {
    id: ID!
    name: String!
  }

  type Receipt {
    product: Product!
  }

  type Wrapper {
    product: Product!
  }

  scalar JSON

  type Query {
    hello: String
  }

  type Mutation {
    createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
    createProduct_(name: String!): Product_! @pubsubPublish(pubsubTopic: "product_underscore_added")
    createNode(name: String!): Node! @pubsubPublish(pubsubTopic: "node_added")
    createReceipt: Receipt! @pubsubPublish(pubsubTopic: "receipt_added")
    wrapProduct: Wrapper! @pubsubPublish(pubsubTopic: "wrap_added")
  }
`;

function productIdAlias(prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX) {
  return encodePubSubPublishKeyAlias(prefix, 'Product', 'id');
}

describe('pubsub publish key helpers', () => {
  it('allocates a non-colliding typename alias', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
          __pubsubPublishTypename: __typename
          __pubsubPublishTypename_1: id
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    expect(inject.typenameAlias).toBe(`${PUBSUB_PUBLISH_TYPENAME_ALIAS}_2`);
    expect(inject.typenameAlias).not.toBe(PUBSUB_PUBLISH_TYPENAME_ALIAS);
    expect(inject.typenameAlias).not.toBe(`${PUBSUB_PUBLISH_TYPENAME_ALIAS}_1`);
  });

  it('merges injected composite key values into existing response objects', () => {
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const materialized = materializeInjectedPubSubKeys(
      {
        name: 'Gadget',
        organization: { name: 'Acme' },
        [encodePubSubPublishKeyAlias(prefix, 'Product', 'organization')]: {
          id: 'org-1',
          code: 'A1',
        },
        [encodePubSubPublishKeyAlias(prefix, 'Product', 'id')]: '7',
        // Client aliased id: name would already set id to the name string.
        id: 'Gadget',
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
    ) as Record<string, unknown>;

    expect(materialized.id).toBe('7');
    expect(materialized.organization).toEqual({
      name: 'Acme',
      id: 'org-1',
      code: 'A1',
    });
  });

  it('decodes length-prefixed aliases when the type name ends with underscore', () => {
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const alias = encodePubSubPublishKeyAlias(prefix, 'Product_', 'id');
    expect(alias).toBe(`${prefix}8_Product__id`);
    const materialized = materializeInjectedPubSubKeys(
      {
        name: 'Gadget',
        [alias]: '9',
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
    ) as Record<string, unknown>;
    expect(materialized.id).toBe('9');
  });

  it('projects the union of multi-key organization leaves', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const map = buildPubSubEntityResolutionMap(schema);
    const productKeys = map.get('Product');
    expect(productKeys).toBeTruthy();

    const stub = projectPubSubKeyStub(
      {
        __typename: 'Product',
        id: '7',
        name: 'Gadget',
        organization: { id: 'org-1', code: 'A1', name: 'Acme' },
      },
      productKeys,
      PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
    );

    expect(stub).toEqual({
      __typename: 'Product',
      id: '7',
      organization: { id: 'org-1', code: 'A1' },
    });
  });

  it('collects concrete implementer keys for abstract publish return types', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    expect(hints.keyedReturnTypes.has('Product')).toBe(true);
    expect(hints.keyedReturnTypes.has('User')).toBe(true);

    const document = parse(/* GraphQL */ `
      mutation {
        createNode(name: "Gadget") {
          ... on Product {
            name
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toContain('... on Product');
    expect(printed).toContain(productIdAlias());
  });

  it('does not inject nested entity keys under an unkeyed publish return', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        createReceipt {
          product {
            name
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(false);
    expect(print(inject.document)).not.toContain(PUBSUB_PUBLISH_KEY_ALIAS_PREFIX);
  });

  it('does not strip keys nested inside custom scalar values', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const injectedAlias = productIdAlias();
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
          meta
          ${injectedAlias}: id
        }
      }
    `);
    const data = {
      createProduct: {
        name: 'Gadget',
        meta: { [injectedAlias]: 'business-value' },
        [injectedAlias]: '7',
      },
    };
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document,
    });
    expect(stripped).toEqual({
      createProduct: {
        name: 'Gadget',
        meta: { [injectedAlias]: 'business-value' },
      },
    });
  });

  it('strips injected keys through named fragment spreads', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const injectedAlias = productIdAlias();
    const document = parse(/* GraphQL */ `
      mutation {
        wrapProduct {
          ...F
        }
      }
      fragment F on Wrapper {
        product {
          name
        }
      }
    `);
    const data = {
      wrapProduct: {
        product: {
          name: 'Gadget',
          [injectedAlias]: '7',
        },
      },
    };
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document,
    });
    expect(stripped).toEqual({
      wrapProduct: {
        product: {
          name: 'Gadget',
        },
      },
    });
  });

  it('resolves abstract cleanup from the injected typename alias', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const injectedAlias = productIdAlias();
    const document = parse(/* GraphQL */ `
      mutation {
        createNode(name: "Gadget") {
          __typename: id
          ... on Product {
            name
          }
        }
      }
    `);
    const data = {
      createNode: {
        __typename: '7',
        [PUBSUB_PUBLISH_TYPENAME_ALIAS]: 'Product',
        name: 'Gadget',
        [injectedAlias]: '7',
      },
    };
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document,
      typenameAlias: PUBSUB_PUBLISH_TYPENAME_ALIAS,
    });
    expect(stripped).toEqual({
      createNode: {
        __typename: '7',
        name: 'Gadget',
      },
    });
  });
});
