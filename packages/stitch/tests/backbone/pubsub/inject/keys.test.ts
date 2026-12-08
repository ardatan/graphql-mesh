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

describe('pubsub publish keys: inject', () => {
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

  it('scopes implementer-only @pubsubPublish inject under parent type conditions', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        interface Node {
          id: ID!
          notice: Notice
        }

        type Notice @key(fields: "id") {
          id: ID!
          secret: String!
        }

        type Product implements Node {
          id: ID!
          notice: Notice @pubsubPublish(pubsubTopic: "product_notice", selection: "{ id secret }")
        }

        type User implements Node {
          id: ID!
          notice: Notice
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
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        update {
          notice {
            id
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toMatch(/\.\.\.\s*on\s+Product\s*\{[\s\S]*notice/);
    expect(printed).toMatch(/\.\.\.\s*on\s+User\s*\{[\s\S]*notice/);
    // Product branch receives the explicit selection source; User does not.
    const productBlock = printed.slice(
      printed.search(/\.\.\.\s*on\s+Product/),
      printed.search(/\.\.\.\s*on\s+User/),
    );
    const userBlock = printed.slice(printed.search(/\.\.\.\s*on\s+User/));
    expect(productBlock).toMatch(/secret/);
    expect(userBlock).not.toMatch(/secret/);
  });

  it('keeps implementer-scoped inject when a nested publish rewrites notice', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        interface Node {
          id: ID!
          notice: Notice
        }

        type Child @key(fields: "id") {
          id: ID!
          name: String!
        }

        type Notice {
          id: ID!
          secret: String!
          child: Child! @pubsubPublish(pubsubTopic: "child_added")
        }

        type Product implements Node {
          id: ID!
          notice: Notice @pubsubPublish(pubsubTopic: "product_notice", selection: "{ id secret }")
        }

        type User implements Node {
          id: ID!
          notice: Notice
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
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    // Nested @pubsubPublish on child rewrites notice's SelectionSet and clones
    // the enclosing FieldNode; deferred Product bindings must re-key on leave.
    const document = parse(/* GraphQL */ `
      mutation {
        update {
          notice {
            id
            child {
              name
            }
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toMatch(/\.\.\.\s*on\s+Product\s*\{[\s\S]*notice/);
    expect(printed).toMatch(/\.\.\.\s*on\s+User\s*\{[\s\S]*notice/);
    const productBlock = printed.slice(
      printed.search(/\.\.\.\s*on\s+Product/),
      printed.search(/\.\.\.\s*on\s+User/),
    );
    const userBlock = printed.slice(printed.search(/\.\.\.\s*on\s+User/));
    expect(productBlock).toMatch(/secret/);
    expect(userBlock).not.toMatch(/secret/);
    expect(printed).toMatch(/__pubsubPublishKey_\d+_Child_id\s*:\s*id/);
  });

  it('preserves configured key-field arguments when injecting aliases', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        type Product @key(fields: "sku(region: \\"US\\")") {
          sku(region: String!): String!
          name: String!
        }

        type Query {
          hello: String
        }

        type Mutation {
          createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }
      `,
      { assumeValid: true },
    );
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          name
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    expect(printed).toMatch(/sku\s*\(\s*region:\s*"US"\s*\)/);
    expect(printed).toMatch(/__pubsubPublishKey_\d+_Product_sku\s*:\s*sku/);
  });

  it('still injects composite key children when the client selects a sibling leaf', () => {
    const schema = buildSchema(
      /* GraphQL */ `
        directive @key(fields: String!) repeatable on OBJECT | INTERFACE
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION

        type Organization {
          id: ID!
          name: String!
        }

        type Product @key(fields: "organization { id }") {
          name: String!
          organization: Organization!
        }

        type Query {
          hello: String
        }

        type Mutation {
          createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
        }
      `,
      { assumeValid: true },
    );
    const map = buildPubSubEntityResolutionMap(schema);
    const hints = buildPubSubPublishKeyHints(schema, map);
    const document = parse(/* GraphQL */ `
      mutation {
        createProduct(name: "Gadget") {
          organization {
            name
          }
        }
      }
    `);
    const inject = injectPubSubPublishKeyFields(document, schema, hints);
    expect(inject.didInject).toBe(true);
    const printed = print(inject.document);
    // Sibling `name` must not suppress the composite key fetch for `id`.
    expect(printed).toMatch(
      /__pubsubPublishKey_\d+_Product_organization\s*:\s*organization\s*\{[\s\S]*id/,
    );
  });
});
