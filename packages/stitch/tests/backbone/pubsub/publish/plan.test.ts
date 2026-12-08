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
import { federationKeySdl, productIdAlias } from './keys-fixtures.js';

describe('pubsub publish keys: plan', () => {
  it('attaches mutation publish descriptors and injects keys for planning', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const operation = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
        }
      }
    `).definitions[0] as OperationDefinitionNode;
    const prepared = prepareMutationPubSubPublishPlan(schema, operation, {});
    expect(prepared.publish).toBeTruthy();
    expect(prepared.publish!.fields).toEqual([
      expect.objectContaining({
        parentTypeName: 'Mutation',
        fieldName: 'createProduct',
        responsePath: ['createProduct'],
        pubsubTopic: 'product_added',
      }),
    ]);
    expect(prepared.publish!.didInjectKeys).toBe(true);
    expect(print(prepared.planningOperation)).toContain(productIdAlias());
    expect(print(operation)).not.toContain(PUBSUB_PUBLISH_KEY_ALIAS_PREFIX);
  });

  it('records publish response paths at each fragment spread site', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        type Product @key(fields: "id") {
          id: ID!
          name: String!
          publishProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }

        type Wrapper {
          publishProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }

        type Query {
          hello: String
        }

        type Mutation {
          a: Wrapper!
          b: Wrapper!
        }
      `,
      { assumeValid: true },
    );
    const document = parse(/* GraphQL */ `
      mutation {
        a {
          ...PublishWrap
        }
        b {
          ...PublishWrap
        }
      }
      fragment PublishWrap on Wrapper {
        publishProduct(name: "Gadget") {
          name
        }
      }
    `);
    const operation = document.definitions.find(
      (def): def is OperationDefinitionNode => def.kind === Kind.OPERATION_DEFINITION,
    )!;
    const fragments = Object.create(null);
    for (const def of document.definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }
    const prepared = prepareMutationPubSubPublishPlan(schema, operation, fragments);
    const paths = prepared.publish?.fields.map(f => f.responsePath) ?? [];
    expect(paths).toEqual(
      expect.arrayContaining([
        ['a', 'publishProduct'],
        ['b', 'publishProduct'],
      ]),
    );
    expect(paths).toHaveLength(2);
  });

  it('collects @pubsubPublish on concrete implementers selected through an interface', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        interface Node {
          id: ID!
          notice: String
        }

        type Product implements Node {
          id: ID!
          notice: String @pubsubPublish(pubsubTopic: "product_notice")
        }

        type User implements Node {
          id: ID!
          notice: String
        }

        type Query {
          hello: String
        }

        type Mutation {
          update: Node!
        }
      `,
      { assumeValid: true },
    );
    const operation = parse(/* GraphQL */ `
      mutation {
        update {
          __typename
          notice
        }
      }
    `).definitions[0] as OperationDefinitionNode;
    const prepared = prepareMutationPubSubPublishPlan(schema, operation, {});
    expect(prepared.publish?.fields).toEqual([
      expect.objectContaining({
        parentTypeName: 'Product',
        fieldName: 'notice',
        responsePath: ['update', 'notice'],
        pubsubTopic: 'product_notice',
      }),
    ]);
  });
});
