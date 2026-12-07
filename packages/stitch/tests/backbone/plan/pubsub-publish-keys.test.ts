import { buildSchema, parse, print } from 'graphql';
import { stripInjectedPubSubKeys } from '../../../src/backbone/execute/stripInjectedPubsubKeys.js';
import {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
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

  type User implements Node @key(fields: "id") {
    id: ID!
    name: String!
  }

  scalar JSON

  type Query {
    hello: String
  }

  type Mutation {
    createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
    createNode(name: String!): Node! @pubsubPublish(pubsubTopic: "node_added")
  }
`;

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
        [`${prefix}Product__organization`]: { id: 'org-1', code: 'A1' },
        [`${prefix}Product__id`]: '7',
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
    expect(printed).toContain(`${PUBSUB_PUBLISH_KEY_ALIAS_PREFIX}Product__id`);
  });

  it('does not strip keys nested inside custom scalar values', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
          meta
          ${PUBSUB_PUBLISH_KEY_ALIAS_PREFIX}Product__id: id
        }
      }
    `);
    const data = {
      createProduct: {
        name: 'Gadget',
        meta: { [`${PUBSUB_PUBLISH_KEY_ALIAS_PREFIX}Product__id`]: 'business-value' },
        [`${PUBSUB_PUBLISH_KEY_ALIAS_PREFIX}Product__id`]: '7',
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
        meta: { [`${PUBSUB_PUBLISH_KEY_ALIAS_PREFIX}Product__id`]: 'business-value' },
      },
    });
  });
});
