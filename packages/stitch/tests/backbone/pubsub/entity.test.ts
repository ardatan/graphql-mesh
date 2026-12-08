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
} from '../../../src/backbone/pubsub/publish/keys.js';
import { prepareMutationPubSubPublishPlan } from '../../../src/backbone/pubsub/publish/plan.js';
import { stripInjectedPubSubKeys } from '../../../src/backbone/pubsub/strip/injectedKeys.js';
import { federationKeySdl, productIdAlias } from './publish/keys-fixtures.js';

describe('pubsub publish keys: entity map and aliases', () => {
  it('parses JSONSelection source fields with aliases', () => {
    expect(sourceFieldsFromPubSubSelection('{ id title: name }')).toEqual(['id', 'name']);
    expect(sourceFieldsFromPubSubSelection('{ title : name }')).toEqual(['name']);
    expect(sourceFieldsFromPubSubSelection('{ id want: $args.id }')).toEqual(['id']);
    expect(sourceFieldsFromPubSubSelection('{ title: $this.name }')).toEqual(['name']);
    expect(sourceFieldsFromPubSubSelection('{ title: $this.name want: $args.id }')).toEqual([
      'name',
    ]);
  });

  it('falls back to abstract keys when a concrete implementer has none', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        interface Node @key(fields: "id") {
          id: ID!
        }

        type Product implements Node {
          id: ID!
          name: String!
        }

        type Query {
          hello: String
        }

        type Mutation {
          createNode(name: String!): Node! @pubsubPublish(pubsubTopic: "node_added")
        }
      `,
      { assumeValid: true },
    );
    const map = buildPubSubEntityResolutionMap(schema);
    expect(map.get('Product')).toBeUndefined();
    expect(map.get('Node')).toBeTruthy();
    const hints = buildPubSubPublishKeyHints(schema, map);
    expect(hints.keyedReturnTypes.has('Product')).toBe(true);
    expect(print(hints.keyedReturnTypes.get('Product')!)).toContain('id');
  });

  it('scopes explicit selection sources to the publish field that declares them', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        type Item @key(fields: "id") {
          id: ID!
          name: String!
          secret: String
        }

        type Query {
          hello: String
        }

        type Mutation {
          updateItem: Item! @pubsubPublish(pubsubTopic: "item_updated")
          auditItem: Item! @pubsubPublish(pubsubTopic: "item_audited", selection: "{ secret }")
        }
      `,
      { assumeValid: true },
    );
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    expect(hints.extraFieldsByPublishField.get('Mutation.auditItem')?.get('Item')).toEqual([
      'secret',
    ]);
    expect(hints.extraFieldsByPublishField.get('Mutation.updateItem')).toBeUndefined();

    const document = parse(/* GraphQL */ `
      mutation {
        updateItem {
          name
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    const printed = print(inject.document);
    expect(printed).not.toMatch(/secret/);
    expect(printed).toContain(encodePubSubPublishKeyAlias(inject.keyAliasPrefix, 'Item', 'id'));
  });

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
});
