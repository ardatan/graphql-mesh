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

describe('pubsub publish keys: strip basic', () => {
  it('strips overlapping fragment fields once per response key', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        type Nested {
          id: ID!
          name: String!
        }

        type Item {
          id: ID!
          nested: Nested!
        }

        type Query {
          hello: String
        }

        type Mutation {
          updateItem: Item! @pubsubPublish(pubsubTopic: "item_updated")
        }
      `,
      { assumeValid: true },
    );
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const nestedAlias = encodePubSubPublishKeyAlias(prefix, 'Nested', 'id');
    const document = parse(/* GraphQL */ `
      mutation {
        updateItem {
          nested {
            name
          }
          ... on Item {
            nested {
              name
            }
          }
        }
      }
    `);
    const data = {
      updateItem: {
        nested: {
          name: 'n',
          [nestedAlias]: 'nested-id',
        },
      },
    };
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      keyAliasPrefix: prefix,
      typenameAlias: PUBSUB_PUBLISH_TYPENAME_ALIAS,
      schema,
      document,
    });
    expect(stripped).toEqual({
      updateItem: {
        nested: {
          name: 'n',
        },
      },
    });
  });

  it('preserves execution symbol annotations while stripping inject aliases', () => {
    const injectedAlias = productIdAlias();
    const marker = Symbol('object-subschema');
    const data = {
      createProduct: Object.assign(
        {
          name: 'Gadget',
          [injectedAlias]: '7',
        },
        {},
      ),
    };
    Object.defineProperty(data.createProduct, marker, {
      value: 'subgraph-a',
      enumerable: false,
      configurable: true,
    });
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
        }
      }
    `);
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document,
    }) as typeof data;
    expect(stripped).toEqual({
      createProduct: {
        name: 'Gadget',
      },
    });
    expect(Object.getOwnPropertyDescriptor(stripped.createProduct, marker)?.value).toBe(
      'subgraph-a',
    );
  });

  it('preserves an own enumerable __proto__ response key while stripping injects', () => {
    const injectedAlias = productIdAlias();
    const createProduct = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(createProduct, '__proto__', {
      value: 'keep-me',
      enumerable: true,
      configurable: true,
      writable: true,
    });
    createProduct.name = 'Gadget';
    createProduct[injectedAlias] = '7';
    const data = { createProduct };
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
        }
      }
    `);
    const stripped = stripInjectedPubSubKeys(data, {
      didInject: true,
      schema,
      document,
    }) as { createProduct: Record<string, unknown> };
    expect(Object.prototype.hasOwnProperty.call(stripped.createProduct, '__proto__')).toBe(true);
    expect(stripped.createProduct.__proto__).toBe('keep-me');
    expect(stripped.createProduct.name).toBe('Gadget');
    expect(stripped.createProduct[injectedAlias]).toBeUndefined();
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
});
