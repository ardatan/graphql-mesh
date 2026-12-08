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

export const federationKeySdl = /* GraphQL */ `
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

export function productIdAlias(prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX) {
  return encodePubSubPublishKeyAlias(prefix, 'Product', 'id');
}
