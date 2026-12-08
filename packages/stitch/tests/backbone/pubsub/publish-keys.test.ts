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
} from '../../../src/backbone/pubsub/publishKeys.js';
import { prepareMutationPubSubPublishPlan } from '../../../src/backbone/pubsub/publishPlan.js';
import { stripInjectedPubSubKeys } from '../../../src/backbone/pubsub/stripInjectedKeys.js';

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
  it('parses JSONSelection source fields with aliases', () => {
    expect(sourceFieldsFromPubSubSelection('{ id title: name }')).toEqual(['id', 'name']);
    expect(sourceFieldsFromPubSubSelection('{ title : name }')).toEqual(['name']);
    expect(sourceFieldsFromPubSubSelection('{ id want: $args.id }')).toEqual(['id']);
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

  it('injects typename on abstract ancestors of nested @pubsubPublish fields', () => {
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
          publishProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }

        type Wrapper {
          node: Node!
        }

        type Query {
          hello: String
        }

        type Mutation {
          wrapNode: Wrapper!
        }
      `,
      { assumeValid: true },
    );
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        wrapNode {
          node {
            publishProduct(name: "Gadget") {
              name
            }
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toContain(inject.typenameAlias);
    expect(printed).toContain(productIdAlias(inject.keyAliasPrefix));
  });

  it('injects ancestor typename when nested publish lives in a named fragment', () => {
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
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    // Abstract Node only reaches @pubsubPublish through a named fragment on Product.
    const document = parse(/* GraphQL */ `
      mutation {
        wrapNode {
          node {
            ...ProductPublish
          }
        }
      }
      fragment ProductPublish on Product {
        publishProduct(name: "Gadget") {
          name
          meta
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toContain(inject.typenameAlias);
    expect(printed).toContain(productIdAlias(inject.keyAliasPrefix));
    // Typename alias must land on the abstract ancestor `node` selection set,
    // not only inside a later fragment definition.
    const op = inject.document.definitions.find(
      (def): def is OperationDefinitionNode => def.kind === Kind.OPERATION_DEFINITION,
    );
    expect(op).toBeDefined();
    const findField = (
      sels: readonly SelectionNode[] | undefined,
      name: string,
    ): FieldNode | undefined => {
      for (const sel of sels ?? []) {
        if (sel.kind === Kind.FIELD && sel.name.value === name) {
          return sel;
        }
        if (
          (sel.kind === Kind.INLINE_FRAGMENT || sel.kind === Kind.FIELD) &&
          'selectionSet' in sel &&
          sel.selectionSet
        ) {
          const nested = findField(sel.selectionSet.selections, name);
          if (nested) {
            return nested;
          }
        }
      }
      return undefined;
    };
    const nodeField = findField(op!.selectionSet.selections, 'node');
    expect(
      nodeField?.selectionSet?.selections.some(
        sel =>
          sel.kind === Kind.FIELD &&
          sel.name.value === '__typename' &&
          sel.alias?.value === inject.typenameAlias,
      ),
    ).toBe(true);

    const injectedAlias = productIdAlias(inject.keyAliasPrefix);
    const stripped = stripInjectedPubSubKeys(
      {
        wrapNode: {
          node: {
            [inject.typenameAlias]: 'Product',
            publishProduct: {
              name: 'Gadget',
              [injectedAlias]: '7',
              meta: { [injectedAlias]: 'business-value' },
            },
          },
        },
      },
      {
        didInject: true,
        schema,
        document: inject.document,
        keyAliasPrefix: inject.keyAliasPrefix,
        typenameAlias: inject.typenameAlias,
      },
    );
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
  });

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
