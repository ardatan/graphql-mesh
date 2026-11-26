import { Kind, parse, type ExecutionResult } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable } from '@graphql-tools/utils';
import { findRootSubscription } from '../../../../src/backbone/execute/resolveTo/subscription';
import {
  buildStitchPlan,
  getBackboneExecutorBySchema,
  type StitchPlanNode,
} from '../../../../src/backbone/index';
import { stitchSchemas } from '../../../../src/stitchSchemas';

const RESOLVE_TO_TYPEDEFS = /* GraphQL */ `
  scalar ResolveToSourceArgs
  directive @resolveTo(
    requiredSelectionSet: String
    sourceName: String
    sourceTypeName: String
    sourceFieldName: String
    sourceSelectionSet: String
    sourceArgs: ResolveToSourceArgs
    keyField: String
    keysArg: String
    valueKeyField: String
    pubsubTopic: String
    filterBy: String
    additionalArgs: ResolveToSourceArgs
    result: String
    resultType: String
  ) on FIELD_DEFINITION
`;

function assertAsyncIterable<T>(value: unknown): asserts value is AsyncIterable<T> {
  expect(isAsyncIterable(value)).toBe(true);
}

describe('backbone @resolveTo(pubsubTopic)', () => {
  it('plans subscription root as Subscription', () => {
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String!
        }
        type Query {
          productById(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          productById: (_: unknown, { id }: { id: string }) => ({ id, name: `P-${id}` }),
        },
      },
    });

    const schema = stitchSchemas({
      subschemas: [{ schema: products, name: 'products' }],
      typeDefs: [
        RESOLVE_TO_TYPEDEFS,
        /* GraphQL */ `
          extend schema {
            subscription: Subscription
          }
          type Subscription {
            newProduct: Product! @resolveTo(pubsubTopic: "new_product")
          }
        `,
      ],
    });

    const doc = parse(/* GraphQL */ `
      subscription {
        newProduct {
          id
          name
        }
      }
    `);
    const operation = doc.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
    const plan = buildStitchPlan(schema, operation, {});
    expect(plan.incomplete).toBe(false);
    const hop = findRootSubscription(plan.root);
    expect(hop?.kind).toBe('Subscription');
    expect(hop?.pubsubTopic).toBe('new_product');
    expect(hop?.responseKey).toBe('newProduct');
  });

  it('subscribes and yields event payload through the backbone executor', async () => {
    await using pubsub = new MemPubSub();
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String!
        }
        type Query {
          _empty: String
        }
      `,
    });

    const schema = stitchSchemas({
      subschemas: [{ schema: products, name: 'products' }],
      typeDefs: [
        RESOLVE_TO_TYPEDEFS,
        /* GraphQL */ `
          extend schema {
            subscription: Subscription
          }
          type Subscription {
            newProduct: Product! @resolveTo(pubsubTopic: "new_product")
          }
        `,
      ],
    });

    const executor = getBackboneExecutorBySchema(schema);
    const document = parse(/* GraphQL */ `
      subscription {
        newProduct {
          id
          name
        }
      }
    `);
    const result = await executor({ document, context: { pubsub } });
    assertAsyncIterable<ExecutionResult>(result);
    const iter = result[Symbol.asyncIterator]();

    setTimeout(() => {
      pubsub.publish('new_product', { id: '1', name: 'Roborock' });
    }, 0);

    await expect(iter.next()).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          newProduct: { id: '1', name: 'Roborock' },
        },
      },
    });

    await iter.return?.();
  });

  it('applies filterBy and result path before writing the event', async () => {
    await using pubsub = new MemPubSub();
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String!
        }
        type Query {
          _empty: String
        }
      `,
    });

    const schema = stitchSchemas({
      subschemas: [{ schema: products, name: 'products' }],
      typeDefs: [
        RESOLVE_TO_TYPEDEFS,
        /* GraphQL */ `
          extend schema {
            subscription: Subscription
          }
          type Subscription {
            productUpdated(id: ID!): Product!
              @resolveTo(
                pubsubTopic: "product_updated"
                filterBy: "root.item.id === args.id"
                result: "item"
              )
          }
        `,
      ],
    });

    const executor = getBackboneExecutorBySchema(schema);
    const document = parse(/* GraphQL */ `
      subscription ($id: ID!) {
        productUpdated(id: $id) {
          id
          name
        }
      }
    `);
    const result = await executor({
      document,
      variables: { id: 'keep' },
      context: { pubsub },
    });
    assertAsyncIterable<ExecutionResult>(result);
    const iter = result[Symbol.asyncIterator]();

    setTimeout(() => {
      pubsub.publish('product_updated', { item: { id: 'skip', name: 'Nope' } });
      pubsub.publish('product_updated', { item: { id: 'keep', name: 'Yes' } });
    }, 0);

    await expect(iter.next()).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          productUpdated: { id: 'keep', name: 'Yes' },
        },
      },
    });

    await iter.return?.();
  });

  it('runs continue Fetch after the event for merged entity fields', async () => {
    await using pubsub = new MemPubSub();
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String!
          price: Int!
        }
        type Query {
          productById(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          productById: (_: unknown, { id }: { id: string }) => ({
            id,
            name: `fetched-${id}`,
            price: 42,
          }),
        },
      },
    });

    const schema = stitchSchemas({
      subschemas: [
        {
          schema: products,
          name: 'products',
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'productById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      typeDefs: [
        RESOLVE_TO_TYPEDEFS,
        /* GraphQL */ `
          extend schema {
            subscription: Subscription
          }
          type Subscription {
            newProduct: Product! @resolveTo(pubsubTopic: "new_product")
          }
        `,
      ],
    });

    const executor = getBackboneExecutorBySchema(schema);
    const document = parse(/* GraphQL */ `
      subscription {
        newProduct {
          id
          name
          price
        }
      }
    `);

    // Plan should carry a continue hop for merged Product fields.
    const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
    const plan = buildStitchPlan(schema, operation, {});
    const hop = findRootSubscription(plan.root) as Extract<
      StitchPlanNode,
      { kind: 'Subscription' }
    >;
    expect(hop.continue).toBeTruthy();

    const result = await executor({ document, context: { pubsub } });
    assertAsyncIterable<ExecutionResult>(result);
    const iter = result[Symbol.asyncIterator]();

    setTimeout(() => {
      // Event carries only id; name/price come from merge Fetch continue.
      pubsub.publish('new_product', { id: '7' });
    }, 0);

    await expect(iter.next()).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          newProduct: { id: '7', name: 'fetched-7', price: 42 },
        },
      },
    });

    await iter.return?.();
  });

  it('keeps event Product leaves and hydrates nested Review entity fields', async () => {
    await using pubsub = new MemPubSub();
    const productsById: Record<string, { id: string; name: string; price: number }> = {
      '10': { id: '10', name: 'StoredDesk', price: 1 },
    };
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String!
          price: Float!
          review: Review
        }
        type Review {
          id: ID!
        }
        type Query {
          productById(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          productById: (_: unknown, { id }: { id: string }) => {
            const p = productsById[id];
            return p ? { ...p, name: `Resolved ${p.name}` } : null;
          },
        },
        Product: {
          review: (product: { id: string }) => ({ id: product.id }),
        },
      },
    });
    const reviews = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Review {
          id: ID!
          content: String
        }
        type Product {
          id: ID!
        }
        type Query {
          reviewById(id: ID!): Review
        }
      `,
      resolvers: {
        Query: {
          reviewById: (_: unknown, { id }: { id: string }) => ({
            id,
            content: `Resolved review for the product with the id of ${id}`,
          }),
        },
      },
    });

    const schema = stitchSchemas({
      subschemas: [
        {
          schema: products,
          name: 'products',
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'productById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          schema: reviews,
          name: 'reviews',
          merge: {
            Review: {
              selectionSet: '{ id }',
              fieldName: 'reviewById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      typeDefs: [
        RESOLVE_TO_TYPEDEFS,
        /* GraphQL */ `
          extend schema {
            subscription: Subscription
          }
          type Subscription {
            newProduct: Product! @resolveTo(pubsubTopic: "new_product")
          }
        `,
      ],
    });

    const executor = getBackboneExecutorBySchema(schema);
    const document = parse(/* GraphQL */ `
      subscription {
        newProduct {
          id
          name
          price
          review {
            id
            content
          }
        }
      }
    `);

    const result = await executor({ document, context: { pubsub } });
    assertAsyncIterable<ExecutionResult>(result);
    const iter = result[Symbol.asyncIterator]();

    setTimeout(() => {
      // Event carries Product leaves (like edfs publish); review comes from merge.
      pubsub.publish('new_product', { id: '10', name: 'Desk', price: 199.99 });
    }, 0);

    await expect(iter.next()).resolves.toMatchObject({
      done: false,
      value: {
        data: {
          newProduct: {
            id: '10',
            name: 'Desk',
            price: 199.99,
            review: {
              id: '10',
              content: 'Resolved review for the product with the id of 10',
            },
          },
        },
      },
    });

    await iter.return?.();
  });
});
