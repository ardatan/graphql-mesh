import {
  buildSchema,
  Kind,
  parse,
  print,
  type FieldNode,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  encodePubSubPublishKeyAlias,
  injectPubSubPublishKeyFields,
  materializeInjectedPubSubKeys,
  projectPubSubKeyStub,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
  sourceFieldsFromPubSubSelection,
} from '../../../../src/backbone/pubsub/publish/keys.js';
import { prepareMutationPubSubPublishPlan } from '../../../../src/backbone/pubsub/publish/plan.js';
import { stripInjectedPubSubKeys } from '../../../../src/backbone/pubsub/strip/injectedKeys.js';
import { federationKeySdl, productIdAlias } from '../publish/keys-fixtures.js';

describe('pubsub publish keys: strip abstract', () => {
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

  it('strips nested publish aliases under an abstract ancestor without client __typename', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        interface Node {
          id: ID!
          publishProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }

        type Product implements Node @key(fields: "id") {
          id: ID!
          name: String!
          meta: JSON
          publishProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }

        type Wrapper {
          node: Node!
        }

        scalar JSON

        type Query {
          hello: String
        }

        type Mutation {
          wrapNode: Wrapper!
        }
      `,
      { assumeValid: true },
    );
    // Nested publish under abstract Node: client omits __typename on node.
    const document = parse(/* GraphQL */ `
      mutation {
        wrapNode {
          node {
            ... on Product {
              publishProduct(name: "Gadget") {
                name
              }
            }
          }
        }
      }
    `);
    // Simulate gateway inject under the nested publish return (Product).
    const injectedAlias = productIdAlias();
    const data = {
      wrapNode: {
        node: {
          // No __typename / injected typename on the abstract ancestor.
          publishProduct: {
            name: 'Gadget',
            [injectedAlias]: '7',
            meta: { [injectedAlias]: 'business-value' },
          },
        },
      },
    };
    // Client document does not select meta; include it on the value to prove
    // selection-shaped cleanup still treats JSON leaves as opaque when the
    // field is selected in a parallel fixture below.
    const documentWithMeta = parse(/* GraphQL */ `
      mutation {
        wrapNode {
          node {
            ... on Product {
              publishProduct(name: "Gadget") {
                name
                meta
              }
            }
          }
        }
      }
    `);
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document: documentWithMeta,
    });
    expect(stripped).toEqual({
      wrapNode: {
        node: {
          publishProduct: {
            name: 'Gadget',
            meta: { [injectedAlias]: 'business-value' },
          },
        },
      },
    });
    // Same path without selecting meta: alias still removed, no deep scalar walk needed.
    const strippedNoMeta = stripInjectedPubSubKeys(
      {
        wrapNode: {
          node: {
            publishProduct: {
              name: 'Gadget',
              [injectedAlias]: '7',
            },
          },
        },
      },
      { didInject: true, schema, document },
    );
    expect(strippedNoMeta).toEqual({
      wrapNode: {
        node: {
          publishProduct: {
            name: 'Gadget',
          },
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
