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

describe('pubsub publish keys: materialize', () => {
  it('keeps aliased JSON scalars opaque during materialize', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar JSON

        type Item {
          id: ID!
          details: ItemDetails
          meta: JSON
        }

        type ItemDetails {
          first: String
        }

        type Query {
          hello: String
        }

        type Mutation {
          updateItem: Item! @pubsubPublish(pubsubTopic: "item_updated", selection: "{ details }")
        }
      `,
      { assumeValid: true },
    );
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const injectLookalike = `${prefix}id`;
    const clientSelections = parse(/* GraphQL */ `
      {
        details: meta
      }
    `).definitions[0] as { selectionSet: { selections: readonly unknown[] } };
    const materialized = materializeInjectedPubSubKeys(
      {
        details: { [injectLookalike]: 'leaked', id: 'keep' },
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
      {
        schema,
        outputType: schema.getMutationType()!.getFields().updateItem.type,
        selections: clientSelections.selectionSet.selections as any,
      },
    ) as Record<string, unknown>;
    // Without alias awareness, `details` would resolve to ItemDetails and decode
    // the lookalike key. With `details: meta`, the JSON value stays opaque.
    expect(materialized.details).toEqual({ [injectLookalike]: 'leaked', id: 'keep' });
  });

  it('filters fragment response-key maps by runtime typename during materialize', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar JSON

        type A {
          id: ID!
          meta: JSON
          otherMeta: Nested
        }

        type B {
          id: ID!
          otherMeta: JSON
          meta: Nested
        }

        type Nested {
          first: String
        }

        union Item = A | B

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
    const injectLookalike = `${prefix}id`;
    const clientSelections = parse(/* GraphQL */ `
      {
        __typename
        ... on A {
          details: meta
        }
        ... on B {
          details: otherMeta
        }
      }
    `).definitions[0] as { selectionSet: { selections: readonly unknown[] } };
    const materialized = materializeInjectedPubSubKeys(
      {
        __typename: 'A',
        details: { [injectLookalike]: 'leaked', id: 'keep' },
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
      {
        schema,
        outputType: schema.getMutationType()!.getFields().updateItem.type,
        selections: clientSelections.selectionSet.selections as any,
      },
    ) as Record<string, unknown>;
    // Later `... on B { details: otherMeta }` must not overwrite A's `details: meta`
    // mapping; otherwise Nested would walk the JSON and decode lookalike keys.
    expect(materialized.details).toEqual({ [injectLookalike]: 'leaked', id: 'keep' });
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

  it('keeps custom scalar JSON opaque during materialization', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const productType = schema.getType('Product');
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const injectedAlias = encodePubSubPublishKeyAlias(prefix, 'Product', 'id');
    const nestedStyleBusinessKey = `${prefix}id`;
    const topLevelStyleBusinessKey = injectedAlias;
    const materialized = materializeInjectedPubSubKeys(
      {
        name: 'Gadget',
        [injectedAlias]: '7',
        meta: {
          id: 'business-id',
          [nestedStyleBusinessKey]: 'nested-lookalike',
          [topLevelStyleBusinessKey]: 'toplevel-lookalike',
        },
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
      { schema, outputType: productType as any },
    ) as Record<string, unknown>;

    expect(materialized.id).toBe('7');
    expect(materialized.meta).toEqual({
      id: 'business-id',
      [nestedStyleBusinessKey]: 'nested-lookalike',
      [topLevelStyleBusinessKey]: 'toplevel-lookalike',
    });
  });

  it('replaces client-aliased scalar values with injected leaf sources', () => {
    const schema = buildSchema(federationKeySdl, { assumeValid: true });
    const productType = schema.getType('Product');
    const prefix = PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
    const metaAlias = encodePubSubPublishKeyAlias(prefix, 'Product', 'meta');
    const materialized = materializeInjectedPubSubKeys(
      {
        // Client selected `meta: otherMeta` so response key `meta` holds otherMeta.
        meta: { from: 'otherMeta' },
        [metaAlias]: { from: 'meta' },
      },
      prefix,
      PUBSUB_PUBLISH_TYPENAME_ALIAS,
      { schema, outputType: productType as any },
    ) as Record<string, unknown>;
    expect(materialized.meta).toEqual({ from: 'meta' });
  });
});
