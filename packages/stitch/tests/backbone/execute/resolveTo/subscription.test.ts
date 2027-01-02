import {
  GraphQLError,
  GraphQLScalarType,
  Kind,
  parse,
  versionInfo,
  type ExecutionResult,
  type GraphQLSchema,
} from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import { RESOLVE_TO_DIRECTIVE_SDL } from '@graphql-mesh/json-selection';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable } from '@graphql-tools/utils';
import { BackboneStatus, getBackboneStatus } from '../../../../src/backbone/backboneStatus';
import { executeQueryPlan } from '../../../../src/backbone/executeQueryPlan';
import { buildQueryPlan, getBackboneExecutorBySchema } from '../../../../src/backbone/index';
import { stitchSchemas } from '../../../../src/stitchSchemas';
import { variableValuesForSubscription } from '../../../../src/variableValues';
import { findRootSubscription, planTree } from '../../planTree';

const RESOLVE_TO_TYPEDEFS = RESOLVE_TO_DIRECTIVE_SDL;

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
    const plan = buildQueryPlan(schema, operation, {});
    expect(plan.incomplete).toBe(false);
    const node = findRootSubscription(planTree(plan));
    expect(node?.kind).toBe('Subscription');
    expect(node?.pubsubTopic).toBe('new_product');
    expect(node?.responseKey).toBe('newProduct');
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

  it('hydrates missing merged entity fields after the event', async () => {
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

    // Merged entity fields are hydrated per event by hydrateEventPayload (so
    // event leaves win), leaving node.continue empty when there are no nested
    // gateway-local nodes.
    const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
    const plan = buildQueryPlan(schema, operation, {});
    const node = findRootSubscription(planTree(plan));
    expect(node.continue).toBeUndefined();

    const result = await executor({ document, context: { pubsub } });
    assertAsyncIterable<ExecutionResult>(result);
    const iter = result[Symbol.asyncIterator]();

    setTimeout(() => {
      // Event carries only id; name/price come from missing-field hydration.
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

  describe('event hydration', () => {
    function makeEventSchema(hooks: { onReview?: (id: string) => unknown } = {}) {
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Event {
            id: ID!
          }
          type ProductEvent implements Event {
            id: ID!
            review: Review
          }
          type OtherEvent implements Event {
            id: ID!
            note: String
          }
          type Review {
            id: ID!
          }
          type Details {
            review: Review
          }
          type Product {
            id: ID!
            name: String!
            review: Review
            details: Details
          }
          type Query {
            productById(id: ID!): Product
          }
        `,
        resolvers: {
          Query: {
            productById: (_: unknown, { id }: { id: string }) => ({ id, name: `p-${id}` }),
          },
        },
      });
      const reviews = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
            rating: Int
          }
          type Query {
            reviewById(id: ID!): Review
          }
        `,
        resolvers: {
          Query: {
            reviewById: async (_: unknown, { id }: { id: string }) => {
              await hooks.onReview?.(id);
              return { id, content: `content-${id}`, rating: 5 };
            },
          },
        },
      });
      return stitchSchemas({
        resolvers: {
          Instant: new GraphQLScalarType({
            name: 'Instant',
            serialize: (value: unknown) => (value as Date).toISOString(),
          }),
        },
        subschemas: [
          { schema: products, name: 'products' },
          {
            schema: reviews,
            name: 'reviews',
            merge: {
              Review: {
                selectionSet: '{ id }',
                fieldName: 'reviewById',
                args: ({ id }: { id: string }) => {
                  if (id === 'bad') {
                    throw new Error('review lookup failed');
                  }
                  return { id };
                },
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
              newEvent: Event! @resolveTo(pubsubTopic: "new_event")
              tick: Instant! @resolveTo(pubsubTopic: "tick")
              count: Int! @resolveTo(pubsubTopic: "items", result: "items.length")
              fromEnvelope: Product! @resolveTo(pubsubTopic: "envelope", result: "envelope['item']")
              gated: Product! @resolveTo(pubsubTopic: "new_product", filterBy: "context.gate(root)")
            }
            scalar Instant
          `,
        ],
      });
    }

    async function firstEvent(
      document: string,
      topic: string,
      payload: unknown,
      context: Record<string, any> = {},
    ) {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeEventSchema());
      const result = await executor({
        document: parse(document),
        context: { pubsub, ...context },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      setTimeout(() => pubsub.publish(topic, payload), 0);
      const next = await iter.next();
      await iter.return?.();
      return next.value as ExecutionResult;
    }

    it('hydrates an aliased nested field from the publisher field name', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              r: review {
                id
                content
              }
            }
          }
        `,
        'new_product',
        { id: '7', name: 'Desk', review: { id: '7' } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: { id: '7', r: { id: '7', content: 'content-7' } },
      });
    });

    it('reaches merged descendants through non-merged intermediate objects', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details {
                review {
                  id
                  content
                }
              }
            }
          }
        `,
        'new_product',
        { id: '8', name: 'Desk', details: { review: { id: '8' } } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: { id: '8', details: { review: { id: '8', content: 'content-8' } } },
      });
    });

    it('uses the event concrete __typename for abstract selections', async () => {
      const document = /* GraphQL */ `
        subscription {
          newEvent {
            id
            ... on ProductEvent {
              review {
                id
                content
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;
      const productEvent = await firstEvent(document, 'new_event', {
        __typename: 'ProductEvent',
        id: '1',
        review: { id: '1' },
      });
      expect(productEvent.errors).toBeUndefined();
      expect(productEvent.data).toEqual({
        newEvent: { id: '1', review: { id: '1', content: 'content-1' } },
      });

      const otherEvent = await firstEvent(document, 'new_event', {
        __typename: 'OtherEvent',
        id: '2',
        note: 'n',
      });
      expect(otherEvent.data).toEqual({ newEvent: { id: '2', note: 'n' } });
    });

    it('does not mutate frozen or shared publisher payloads', async () => {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeEventSchema());
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            review {
              id
              content
            }
          }
        }
      `);
      const open = async () => {
        const result = await executor({ document, context: { pubsub } });
        assertAsyncIterable<ExecutionResult>(result);
        return result[Symbol.asyncIterator]();
      };
      const [a, b] = [await open(), await open()];
      const payload = Object.freeze({
        __typename: 'Product',
        id: '9',
        name: 'Desk',
        review: Object.freeze({ id: '9' }),
      });
      setTimeout(() => pubsub.publish('new_product', payload), 0);
      const [first, second] = await Promise.all([a.next(), b.next()]);
      for (const step of [first, second]) {
        expect(step.value).toMatchObject({
          data: { newProduct: { id: '9', review: { id: '9', content: 'content-9' } } },
        });
      }
      expect(payload.review).toEqual({ id: '9' });
      expect(Object.keys(payload)).toEqual(['__typename', 'id', 'name', 'review']);
      await a.return?.();
      await b.return?.();
    });

    it('keeps overlapping next() calls on their own event payload', async () => {
      await using pubsub = new MemPubSub();
      const slow = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
          }
          type Query {
            reviewById(id: ID!): Review
          }
        `,
        resolvers: {
          Query: {
            reviewById: async (_: unknown, { id }: { id: string }) => {
              await new Promise(resolve => setTimeout(resolve, id === '1' ? 40 : 1));
              return { id, content: `content-${id}` };
            },
          },
        },
      });
      const base = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
          }
          type Product {
            id: ID!
            review: Review
          }
          type Query {
            _empty: String
          }
        `,
      });
      const schema = stitchSchemas({
        subschemas: [
          { schema: base, name: 'base' },
          {
            schema: slow,
            name: 'slow',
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
              filtered: Product! @resolveTo(pubsubTopic: "new_product", filterBy: "true")
            }
          `,
        ],
      });
      const executor = getBackboneExecutorBySchema(schema);
      for (const field of ['newProduct', 'filtered']) {
        const result = await executor({
          document: parse(/* GraphQL */ `
            subscription {
              ${field} {
                id
                review {
                  id
                  content
                }
              }
            }
          `),
          context: { pubsub },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        const p1 = iter.next();
        const p2 = iter.next();
        setTimeout(() => {
          pubsub.publish('new_product', { id: '1', review: { id: '1' } });
          pubsub.publish('new_product', { id: '2', review: { id: '2' } });
        }, 0);
        const results = await Promise.all([p1, p2]);
        const ids = results.map(r => (r.value as any).data[field].id).sort();
        expect(ids).toEqual(['1', '2']);
        for (const r of results) {
          const data = (r.value as any).data[field];
          expect(data.review).toEqual({ id: data.id, content: `content-${data.id}` });
        }
        await iter.return?.();
      }
    });

    it('does not leave the caller context EXECUTING when the stream ends early', async () => {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeEventSchema());
      const context: Record<string, any> = { pubsub };
      const result = await executor({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
            }
          }
        `),
        context,
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await iter.return?.();
      expect(getBackboneStatus(context)).not.toBe(BackboneStatus.EXECUTING);
    });

    function scriptedSource(events: unknown[]) {
      const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
      let next = 0;
      const source = {
        [Symbol.asyncIterator]: () => ({
          next: async (): Promise<IteratorResult<unknown>> =>
            next < events.length
              ? { done: false, value: events[next++] }
              : new Promise<IteratorResult<unknown>>(() => {}),
          return: ret,
        }),
      };
      return { pubsub: { subscribe: () => source }, ret };
    }

    it('passes object-valued scalar payloads to their serializer intact', async () => {
      const tick = new Date('2026-01-02T03:04:05.000Z');
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            tick
          }
        `,
        'tick',
        tick,
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({ tick: '2026-01-02T03:04:05.000Z' });
    });

    it('keeps aliases of one payload field from overwriting each other', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              a: review {
                content
              }
              b: review {
                rating
              }
            }
          }
        `,
        'new_product',
        { id: '3', name: 'Desk', review: { id: '3' } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: { id: '3', a: { content: 'content-3' }, b: { rating: 5 } },
      });
    });

    it('supports classic quoted result paths', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            fromEnvelope {
              id
              name
            }
          }
        `,
        'envelope',
        { envelope: { item: { id: '6', name: 'Boxed' } } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({ fromEnvelope: { id: '6', name: 'Boxed' } });
    });

    it('scopes hydrated aliases to their response key', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            newProduct {
              details: review {
                content
              }
              d: details {
                review {
                  id
                }
              }
            }
          }
        `,
        'new_product',
        { id: '3', name: 'Desk', review: { id: '3' } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: { details: { content: 'content-3' }, d: null },
      });
    });

    it('applies classic result semantics to array paths such as items.length', async () => {
      const event = await firstEvent(
        /* GraphQL */ `
          subscription {
            count
          }
        `,
        'items',
        { items: [{ id: '1' }, { id: '2' }] },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({ count: 2 });
    });

    it('drops an event whose hydration finishes after return()', async () => {
      let release!: () => void;
      let reviewStarted!: () => void;
      const started = new Promise<void>(resolve => (reviewStarted = resolve));
      const onReview = () =>
        new Promise<void>(resolve => {
          release = resolve;
          reviewStarted();
        });
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeEventSchema({ onReview }));
      const result = await executor({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              review {
                content
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const pending = iter.next();
      setTimeout(() => pubsub.publish('new_product', { id: '2', review: { id: '2' } }), 0);
      await started;
      await iter.return?.();
      release();
      await expect(pending).resolves.toMatchObject({ done: true });
    });

    it('delivers an accepted event that is still hydrating when the source ends', async () => {
      let release!: () => void;
      let reviewStarted!: () => void;
      const started = new Promise<void>(resolve => (reviewStarted = resolve));
      const onReview = () =>
        new Promise<void>(resolve => {
          release = resolve;
          reviewStarted();
        });
      let pulls = 0;
      const pubsub = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> =>
              pulls++ === 0
                ? { done: false, value: { id: '7', review: { id: '7' } } }
                : { done: true, value: undefined },
            return: async () => ({ done: true as const, value: undefined }),
          }),
        }),
      };
      const executor = getBackboneExecutorBySchema(makeEventSchema({ onReview }));
      const result = await executor({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              review {
                content
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const first = iter.next();
      await started;
      // Source reports done while the first event is still hydrating.
      await expect(iter.next()).resolves.toMatchObject({ done: true });
      release();
      await expect(first).resolves.toMatchObject({
        done: false,
        value: { data: { newProduct: { id: '7', review: { content: 'content-7' } } } },
      });
      await expect(iter.next()).resolves.toMatchObject({ done: true });
    });

    it.each(['newProduct', 'gated'])(
      'closes the source and rejects when hydration of %s fails',
      async field => {
        const { pubsub, ret } = scriptedSource([{ id: '8', review: { id: 'bad' } }]);
        const executor = getBackboneExecutorBySchema(makeEventSchema());
        const result = await executor({
          document: parse(/* GraphQL */ `
            subscription {
              ${field} {
                id
                review {
                  content
                }
              }
            }
          `),
          context: { pubsub, gate: () => true },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        await expect(iter.next()).rejects.toThrow('review lookup failed');
        expect(ret).toHaveBeenCalledTimes(1);
        await expect(iter.next()).resolves.toMatchObject({ done: true });
      },
    );

    it('suppresses an unfiltered event that resolves after return()', async () => {
      const onReview = jest.fn();
      let resolveNext!: (value: IteratorResult<unknown>) => void;
      const pubsub = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<unknown>>(resolve => {
                resolveNext = resolve;
              }),
            return: async () => ({ done: true as const, value: undefined }),
          }),
        }),
      };
      const executor = getBackboneExecutorBySchema(makeEventSchema({ onReview }));
      const result = await executor({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              review {
                content
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const pending = iter.next();
      await iter.return?.();
      resolveNext({ done: false, value: { id: '9', review: { id: '9' } } });
      await expect(pending).resolves.toMatchObject({ done: true });
      expect(onReview).not.toHaveBeenCalled();
    });
  });

  describe('filterBy iterator lifecycle', () => {
    function makeFilteredExecutor() {
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Product {
            id: ID!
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
              newProduct: Product! @resolveTo(pubsubTopic: "t", filterBy: "context.seen(root)")
            }
          `,
        ],
      });
      return getBackboneExecutorBySchema(schema);
    }

    const document = parse(/* GraphQL */ `
      subscription {
        newProduct {
          id
        }
      }
    `);

    describe('throw()', () => {
      const run = async (iterator: Record<string, unknown>) => {
        const result = await makeFilteredExecutor()({
          document,
          context: {
            pubsub: { subscribe: () => ({ [Symbol.asyncIterator]: () => iterator }) },
            seen: () => true,
          },
        });
        assertAsyncIterable<ExecutionResult>(result);
        return result[Symbol.asyncIterator]();
      };
      const boom = new Error('boom');

      it('closes a source that handled throw() but stayed open (done: false)', async () => {
        const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
        const iter = await run({
          next: () => new Promise(() => {}),
          throw: async () => ({ done: false, value: undefined }),
          return: ret,
        });
        await expect(iter.throw!(boom)).rejects.toBe(boom);
        expect(ret).toHaveBeenCalledTimes(1);
      });

      it('closes a source whose throw() rejects without masking the original error', async () => {
        const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
        const iter = await run({
          next: () => new Promise(() => {}),
          throw: async () => {
            throw new Error('throw failed');
          },
          return: ret,
        });
        await expect(iter.throw!(boom)).rejects.toBe(boom);
        expect(ret).toHaveBeenCalledTimes(1);
      });

      it('does not close a source again once throw() finished it (done: true)', async () => {
        const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
        const iter = await run({
          next: () => new Promise(() => {}),
          throw: async () => ({ done: true, value: undefined }),
          return: ret,
        });
        await expect(iter.throw!(boom)).rejects.toBe(boom);
        expect(ret).not.toHaveBeenCalled();
      });

      it('returns a rejected promise even when cleanup is fully synchronous', async () => {
        const iter = await run({ next: () => new Promise(() => {}) });
        let returned: Promise<unknown> | undefined;
        expect(() => {
          returned = iter.throw!(boom);
        }).not.toThrow();
        await expect(returned).rejects.toBe(boom);
      });
    });

    it('stops pulling once the source ended while a rejected event was being filtered', async () => {
      let releaseFilter!: (accepted: boolean) => void;
      let pulls = 0;
      const pubsub = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> =>
              ++pulls === 1
                ? { done: false, value: { id: 'a' } }
                : { done: true, value: undefined },
            return: async () => ({ done: true as const, value: undefined }),
          }),
        }),
      };
      const result = await makeFilteredExecutor()({
        document,
        context: {
          pubsub,
          seen: () => new Promise<boolean>(resolve => (releaseFilter = resolve)),
        },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const first = iter.next();
      await new Promise(resolve => setTimeout(resolve, 0));
      await expect(iter.next()).resolves.toMatchObject({ done: true });
      releaseFilter(false);
      await expect(first).resolves.toMatchObject({ done: true });
      expect(pulls).toBe(2);
    });

    it('closes a source without throw() before surfacing the error', async () => {
      const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
      const source = {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<unknown>>(() => {}),
          return: ret,
        }),
      };
      const result = await makeFilteredExecutor()({
        document,
        context: { pubsub: { subscribe: () => source }, seen: () => true },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const boom = new Error('boom');
      await expect(iter.throw!(boom)).rejects.toBe(boom);
      expect(ret).toHaveBeenCalledTimes(1);
    });

    it('skips filtering and hydration when return() lands during a pending pull', async () => {
      let resolveNext!: (value: IteratorResult<unknown>) => void;
      const seen = jest.fn(() => true);
      const source = {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<unknown>>(resolve => {
              resolveNext = resolve;
            }),
          return: async () => ({ done: true as const, value: undefined }),
        }),
      };
      const result = await makeFilteredExecutor()({
        document,
        context: { pubsub: { subscribe: () => source }, seen },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const pending = iter.next();
      await iter.return?.();
      resolveNext({ done: false, value: { id: '1' } });
      await expect(pending).resolves.toMatchObject({ done: true });
      expect(seen).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'an async predicate resolving to false', predicate: () => Promise.resolve(false) },
      { name: 'a rejecting predicate', predicate: () => Promise.reject(new Error('nope')) },
      {
        name: 'a predicate that throws synchronously',
        predicate: (): boolean => {
          throw new Error('nope');
        },
      },
      { name: 'a non-true truthy result', predicate: () => 'yes' },
    ])('skips events when filterBy yields $name', async ({ predicate }) => {
      const delivered: unknown[] = [];
      const calls: unknown[] = [];
      const events = [{ id: 'skipped' }, { id: 'kept' }];
      const { pubsub } = (() => {
        let next = 0;
        return {
          pubsub: {
            subscribe: () => ({
              [Symbol.asyncIterator]: () => ({
                next: async (): Promise<IteratorResult<unknown>> =>
                  next < events.length
                    ? { done: false, value: events[next++] }
                    : new Promise<IteratorResult<unknown>>(() => {}),
                return: async () => ({ done: true as const, value: undefined }),
              }),
            }),
          },
        };
      })();
      const result = await makeFilteredExecutor()({
        document,
        context: {
          pubsub,
          seen: (root: { id: string }) => {
            calls.push(root.id);
            return root.id === 'kept' ? Promise.resolve(true) : predicate();
          },
        },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      delivered.push((await iter.next()).value);
      await iter.return?.();
      expect(calls).toEqual(['skipped', 'kept']);
      expect(delivered).toEqual([{ data: { newProduct: { id: 'kept' } } }]);
    });
  });

  describe('@pubsubOperation', () => {
    it('plans and executes a subgraph-level @pubsubOperation field as the Subscription node', async () => {
      await using pubsub = new MemPubSub();
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          directive @pubsubOperation(
            pubsubTopic: String!
            filterBy: String
            result: String
          ) on FIELD_DEFINITION
          type Product {
            id: ID!
            name: String!
          }
          type Query {
            _empty: String
          }
          type Subscription {
            productUpdated(id: ID!): Product!
              @pubsubOperation(
                pubsubTopic: "product_updated"
                filterBy: "root.item.id === args.id"
                result: "item"
              )
          }
        `,
      });
      const schema = stitchSchemas({
        subschemas: [{ schema: products, name: 'products' }],
      });
      const document = parse(/* GraphQL */ `
        subscription ($id: ID!) {
          productUpdated(id: $id) {
            id
            name
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      const plan = buildQueryPlan(schema, operation, {});
      expect(findRootSubscription(planTree(plan))).toMatchObject({
        kind: 'Subscription',
        pubsubTopic: 'product_updated',
        filterBy: 'root.item.id === args.id',
        result: 'item',
      });

      const result = await getBackboneExecutorBySchema(schema)({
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
        value: { data: { productUpdated: { id: 'keep', name: 'Yes' } } },
      });
      await iter.return?.();
    });

    it('prefers selection over result and maps args/context/env on events', async () => {
      await using pubsub = new MemPubSub();
      const prevFlag = process.env.PUBSUB_SELECTION_TEST_FLAG;
      process.env.PUBSUB_SELECTION_TEST_FLAG = 'from-env';
      try {
        const products = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            directive @pubsubOperation(
              pubsubTopic: String!
              filterBy: String
              result: String
              selection: String
            ) on FIELD_DEFINITION
            type ProductPayload {
              id: ID!
              title: String!
              want: ID!
              tenant: String
              fromEnv: String
            }
            type Query {
              _empty: String
            }
            type Subscription {
              productUpdated(id: ID!): ProductPayload!
                @pubsubOperation(
                  pubsubTopic: "product_updated.{$args.id}"
                  selection: "{ id title: name want: $args.id tenant: $context.tenant fromEnv: $env.PUBSUB_SELECTION_TEST_FLAG }"
                  result: "item"
                )
            }
          `,
        });
        const schema = stitchSchemas({
          subschemas: [{ schema: products, name: 'products' }],
        });
        const document = parse(/* GraphQL */ `
          subscription ($id: ID!) {
            productUpdated(id: $id) {
              id
              title
              want
              tenant
              fromEnv
            }
          }
        `);
        const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
        const plan = buildQueryPlan(schema, operation, {});
        expect(findRootSubscription(planTree(plan))).toMatchObject({
          kind: 'Subscription',
          pubsubTopic: 'product_updated.{$args.id}',
          selection:
            '{ id title: name want: $args.id tenant: $context.tenant fromEnv: $env.PUBSUB_SELECTION_TEST_FLAG }',
          result: 'item',
        });

        const result = await getBackboneExecutorBySchema(schema)({
          document,
          variables: { id: '42' },
          context: { pubsub, tenant: 'acme' },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        setTimeout(() => {
          // `item` would win under legacy result; selection reads top-level fields instead.
          pubsub.publish('product_updated.42', {
            item: { id: 'wrong', name: 'Ignored' },
            id: '42',
            name: 'Lamp',
          });
        }, 0);
        await expect(iter.next()).resolves.toMatchObject({
          done: false,
          value: {
            data: {
              productUpdated: {
                id: '42',
                title: 'Lamp',
                want: '42',
                tenant: 'acme',
                fromEnv: 'from-env',
              },
            },
          },
        });
        await iter.return?.();
      } finally {
        if (prevFlag === undefined) {
          delete process.env.PUBSUB_SELECTION_TEST_FLAG;
        } else {
          process.env.PUBSUB_SELECTION_TEST_FLAG = prevFlag;
        }
      }
    });
  });

  describe('request variables, factory errors and cancellation', () => {
    const quotedPath = 'envelope["a\\"b"]';
    const readTopic = (node: any, variables?: Record<string, any>) => {
      const value = node.fields?.find((f: any) => f.name.value === 'topic')?.value;
      if (value?.kind === Kind.VARIABLE) {
        return variables?.[value.name.value];
      }
      return value?.value;
    };
    const TopicFilter = new GraphQLScalarType({
      name: 'TopicFilter',
      serialize: (value: unknown) => value,
      parseValue: (value: unknown) => {
        topicParseCalls++;
        return value;
      },
      coerceInputValue: (value: unknown) => {
        topicParseCalls++;
        return value;
      },
      parseLiteral: (node: any, variables?: Record<string, any>) => ({
        topic: readTopic(node, variables),
      }),
      coerceInputLiteral: (node: any) => ({ topic: readTopic(node) }),
    } as any);
    let topicParseCalls = 0;
    const makeSchema = (
      extraSubschemas: any[] = [],
      resolvers: Record<string, any> = {},
      onStitchedSchema?: (schema: GraphQLSchema) => GraphQLSchema | void,
    ) => {
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Product {
            id: ID!
            name: String
            review: Review
          }
          type Review {
            id: ID!
          }
          type Query {
            _empty: String
          }
        `,
      });
      return stitchSchemas({
        resolvers: { TopicFilter, ...resolvers },
        onStitchedSchema,
        subschemas: [{ schema: products, name: 'products' }, ...extraSubschemas],
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            extend schema {
              subscription: Subscription
            }
            type Subscription {
              byId(id: ID!): Product!
                @resolveTo(
                  pubsubTopic: "t"
                  filterBy: "context.record(info.variableValues, args) && args.id === 'keep'"
                )
              newProduct: Product! @resolveTo(pubsubTopic: "t")
              dotted: Product! @resolveTo(pubsubTopic: "dotted", result: "meta.item")
              quoted: Product! @resolveTo(pubsubTopic: "quoted", result: ${JSON.stringify(quotedPath)})
              emptyComponent: Product! @resolveTo(pubsubTopic: "empty", result: "meta..item")
              item: Item! @resolveTo(pubsubTopic: "t")
              byProto(id: ID!): Product!
                @resolveTo(pubsubTopic: "t", filterBy: "context.record(args.id)")
              byFilterVar(filter: TopicFilter!): Product! @resolveTo(pubsubTopic: "t")
              byFilter(filter: TopicFilter!): Product!
                @resolveTo(pubsubTopic: "t", filterBy: "context.record(args.filter.topic)")
            }
            scalar TopicFilter
            type Item {
              id: ID!
              label: String
                @resolveTo(sourceName: "nope", sourceTypeName: "Query", sourceFieldName: "x")
            }
          `,
        ],
      });
    };
    const oneEvent = (payload: unknown) => {
      let sent = false;
      return {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> =>
              sent ? new Promise(() => {}) : ((sent = true), { done: false, value: payload }),
            return: async () => ({ done: true as const, value: undefined }),
          }),
        }),
      };
    };

    it('hands filterBy the version-appropriate info.variableValues', async () => {
      const record = jest.fn(() => true);
      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription ($id: ID!) {
            byId(id: $id) {
              id
            }
          }
        `),
        variables: { id: 'keep' },
        context: { pubsub: oneEvent({ id: 'keep' }), record },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await iter.next();
      await iter.return?.();
      const seen = (record.mock.calls[0] as unknown[])[0] as Record<string, any>;
      if (versionInfo.major >= 17) {
        expect(seen.coerced).toEqual({ id: 'keep' });
        expect(seen.sources).toBeDefined();
      } else {
        expect(seen).toEqual({ id: 'keep' });
      }
    });

    it('does not mistake a variable named `coerced` for the variables envelope', async () => {
      const schema = makeSchema();
      expect(
        variableValuesForSubscription(schema, undefined, { coerced: 'keep' }, { major: 17 }),
      ).toEqual({ coerced: { coerced: 'keep' }, sources: {} });
      expect(
        variableValuesForSubscription(schema, undefined, { coerced: 'keep' }, { major: 16 }),
      ).toEqual({ coerced: 'keep' });

      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription ($coerced: ID!) {
            byId(id: $coerced) {
              id
            }
          }
        `),
        variables: { coerced: 'keep' },
        context: { pubsub: oneEvent({ id: 'keep' }), record: () => true },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { byId: { id: 'keep' } } },
      });
      await iter.return?.();
    });

    it('returns a failing async-iterator factory as a request failure', async () => {
      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
            }
          }
        `),
        context: {
          pubsub: {
            subscribe: () => ({
              [Symbol.asyncIterator]: () => {
                throw new Error('factory failed');
              },
            }),
          },
        },
      });
      expect(isAsyncIterable(result)).toBe(false);
      expect(result).toMatchObject({
        data: null,
        errors: [{ message: 'factory failed' }],
      });
    });

    it('checks the whole result path as a literal key before walking segments', async () => {
      for (const [payload, expected] of [
        [
          {
            'meta.item': { id: '1', name: 'literal' },
            meta: { item: { id: '9', name: 'nested' } },
          },
          { id: '1', name: 'literal' },
        ],
        [{ meta: { item: { id: '2', name: 'walked' } } }, { id: '2', name: 'walked' }],
      ] as const) {
        const result = await getBackboneExecutorBySchema(makeSchema())({
          document: parse(/* GraphQL */ `
            subscription {
              dotted {
                id
                name
              }
            }
          `),
          context: { pubsub: oneEvent(payload) },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        await expect(iter.next()).resolves.toMatchObject({
          done: false,
          value: { data: { dotted: expected } },
        });
        await iter.return?.();
      }
    });

    it('substitutes GraphQL 17 variable sources into literal arguments and applies defaults', async () => {
      const run = async (variables: Record<string, unknown>) => {
        const seenTopics: unknown[] = [];
        const record = (topic: unknown) => {
          seenTopics.push(topic);
          return true;
        };
        const result = await getBackboneExecutorBySchema(makeSchema())({
          document: parse(/* GraphQL */ `
            subscription ($topic: String = "other") {
              byFilter(filter: { topic: $topic }) {
                id
              }
            }
          `),
          variables,
          context: { pubsub: oneEvent({ id: '1' }), record },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        await iter.next();
        await iter.return?.();
        return seenTopics[0];
      };
      expect(await run({ topic: 'keep' })).toBe('keep');
      expect(await run({})).toBe('other');
    });

    it('decodes backslash escapes in quoted result keys', async () => {
      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription {
            quoted {
              id
              name
            }
          }
        `),
        context: { pubsub: oneEvent({ envelope: { 'a"b': { id: '5', name: 'escaped' } } }) },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { quoted: { id: '5', name: 'escaped' } } },
      });
      await iter.return?.();
    });

    it('keeps a user-supplied subscribe resolver instead of planning the Mesh PubSub node', async () => {
      const schema = makeSchema([], {
        Subscription: {
          newProduct: {
            async *subscribe() {
              yield { newProduct: { id: 'user', name: 'from-user-resolver' } };
            },
          },
        },
      });
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            name
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      expect(findRootSubscription(planTree(buildQueryPlan(schema, operation, {})))).toBeNull();

      const result = await getBackboneExecutorBySchema(schema)({ document, context: {} });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { newProduct: { id: 'user', name: 'from-user-resolver' } } },
      });
      await iter.return?.();
    });

    it('closes the source once when cleanup is already in flight at return()', async () => {
      let rejectLookup!: () => void;
      let lookupStarted!: () => void;
      let finishClose!: () => void;
      const started = new Promise<void>(resolve => (lookupStarted = resolve));
      const reviews = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
          }
          type Query {
            reviewById(id: ID!): Review
          }
        `,
      });
      const schema = makeSchema([
        {
          schema: reviews,
          name: 'reviews',
          merge: {
            Review: {
              selectionSet: '{ id }',
              fieldName: 'reviewById',
              resolve: () =>
                new Promise((resolve, reject) => {
                  rejectLookup = () => reject(new Error('late failure'));
                  lookupStarted();
                }),
            },
          },
        },
      ]);
      const ret = jest.fn(
        () =>
          new Promise<IteratorResult<unknown>>(resolve => {
            finishClose = () => resolve({ done: true, value: undefined });
          }),
      );
      let sent = false;
      const pubsub = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> =>
              sent
                ? new Promise(() => {})
                : ((sent = true), { done: false, value: { id: '1', review: { id: '1' } } }),
            return: ret,
          }),
        }),
      };
      const result = await getBackboneExecutorBySchema(schema)({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              review {
                content
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const pending = iter.next();
      const rejected = expect(pending).rejects.toThrow('late failure');
      await started;
      rejectLookup();
      // The rejection starts source cleanup; return() lands before it settles.
      await new Promise(resolve => setTimeout(resolve, 0));
      const returning = iter.return?.();
      finishClose();
      await returning;
      await rejected;
      expect(ret).toHaveBeenCalledTimes(1);
    });

    it('keeps a hook-installed subscribe resolver on the classic path', async () => {
      const schema = makeSchema([], {}, built => {
        built.getSubscriptionType()!.getFields().newProduct!.subscribe = async function* () {
          yield { newProduct: { id: 'hook', name: 'from-hook' } };
        };
      });
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            name
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      expect(findRootSubscription(planTree(buildQueryPlan(schema, operation, {})))).toBeNull();
      const result = await getBackboneExecutorBySchema(schema)({ document, context: {} });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { newProduct: { id: 'hook', name: 'from-hook' } } },
      });
      await iter.return?.();
    });

    it('plans the topic node again when the hook removes a resolver-map subscribe', async () => {
      const schema = makeSchema(
        [],
        {
          Subscription: {
            newProduct: {
              async *subscribe() {
                yield { newProduct: { id: 'user', name: 'from-user-resolver' } };
              },
            },
          },
        },
        built => {
          built.getSubscriptionType()!.getFields().newProduct!.subscribe = undefined;
        },
      );
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      expect(findRootSubscription(planTree(buildQueryPlan(schema, operation, {})))).toMatchObject({
        pubsubTopic: 't',
      });
    });

    it('still opens the topic when a nested local field cannot be planned', async () => {
      const schema = makeSchema();
      const document = parse(/* GraphQL */ `
        subscription {
          item {
            id
            label
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      const plan = buildQueryPlan(schema, operation, {});
      expect(plan.incomplete).toBe(false);
      expect(findRootSubscription(planTree(plan))).toMatchObject({ pubsubTopic: 't' });
      const result = await getBackboneExecutorBySchema(schema)({
        document,
        context: { pubsub: oneEvent({ id: '1' }) },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { item: { id: '1', label: null } } },
      });
      await iter.return?.();
    });

    it('treats a variable named __proto__ as a regular variable', async () => {
      const seen: unknown[] = [];
      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription ($__proto__: ID!) {
            byProto(id: $__proto__) {
              id
            }
          }
        `),
        variables: JSON.parse('{"__proto__":"keep"}'),
        context: {
          pubsub: oneEvent({ id: 'keep' }),
          record: (id: unknown) => {
            seen.push(id);
            return true;
          },
        },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { byProto: { id: 'keep' } } },
      });
      await iter.return?.();
      expect(seen).toEqual(['keep']);
    });

    it('shapes the execute bag without re-coercing from wire', () => {
      const schema = makeSchema();
      const defs = parse(/* GraphQL */ `
        subscription ($topic: String!) {
          byFilterVar(filter: { topic: $topic }) {
            id
          }
        }
      `).definitions.flatMap(d =>
        d.kind === Kind.OPERATION_DEFINITION ? (d.variableDefinitions ?? []) : [],
      );
      const sources = { topic: { signature: {}, value: 'keep' } };
      // Empty flat stays empty: coerce happens on the execute lazy bag only.
      const empty = variableValuesForSubscription(schema, defs, Object.create(null), {
        wireValues: { topic: 'from-wire' },
        sources,
        major: 17,
      });
      expect(empty.coerced).toEqual({});
      expect(empty.sources).toBe(sources);

      const filled = variableValuesForSubscription(
        schema,
        defs,
        { topic: 'from-bag' },
        {
          sources,
          major: 17,
        },
      );
      expect(filled.coerced).toEqual({ topic: 'from-bag' });
      expect(filled.sources).toBe(sources);
    });

    it('reuses the request coercion sources instead of coercing variables again', async () => {
      const schema = makeSchema();
      const sources = { topic: { signature: {}, value: 'from-request' } };
      const reused = variableValuesForSubscription(
        schema,
        parse(/* GraphQL */ `
          subscription ($topic: String = "d") {
            byFilterVar(filter: { topic: $topic }) {
              id
            }
          }
        `).definitions.flatMap(d =>
          d.kind === Kind.OPERATION_DEFINITION ? (d.variableDefinitions ?? []) : [],
        ),
        { topic: 'from-request' },
        { sources, major: 17 },
      );
      expect(reused.sources).toBe(sources);
      expect(reused.coerced).toEqual({ topic: 'from-request' });

      if (versionInfo.major >= 17) {
        topicParseCalls = 0;
        const seen: unknown[] = [];
        const result = await getBackboneExecutorBySchema(schema)({
          document: parse(/* GraphQL */ `
            subscription ($f: TopicFilter!) {
              byFilter(filter: $f) {
                id
              }
            }
          `),
          variables: { f: { topic: 'keep' } },
          context: {
            pubsub: oneEvent({ id: '1' }),
            record: (topic: unknown) => {
              seen.push(topic);
              return true;
            },
          },
        });
        assertAsyncIterable<ExecutionResult>(result);
        const iter = result[Symbol.asyncIterator]();
        await expect(iter.next()).resolves.toMatchObject({
          done: false,
          value: { data: { byFilter: { id: '1' } } },
        });
        await iter.return?.();
        expect(seen).toEqual(['keep']);
        expect(topicParseCalls).toBe(1);
      }
    });

    it('preserves empty components in result paths like lodash get', async () => {
      const result = await getBackboneExecutorBySchema(makeSchema())({
        document: parse(/* GraphQL */ `
          subscription {
            emptyComponent {
              id
              name
            }
          }
        `),
        context: {
          pubsub: oneEvent({
            meta: {
              '': { item: { id: '1', name: 'empty-component' } },
              item: { id: '2', name: 'collapsed' },
            },
          }),
        },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      await expect(iter.next()).resolves.toMatchObject({
        done: false,
        value: { data: { emptyComponent: { id: '1', name: 'empty-component' } } },
      });
      await iter.return?.();
    });

    it('closes the source when its read rejects and ignores a read failure after return()', async () => {
      const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
      const failing = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> => {
              throw new Error('read failed');
            },
            return: ret,
          }),
        }),
      };
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
          }
        }
      `);
      const open = async (pubsub: unknown) => {
        const result = await getBackboneExecutorBySchema(makeSchema())({
          document,
          context: { pubsub },
        });
        assertAsyncIterable<ExecutionResult>(result);
        return result[Symbol.asyncIterator]();
      };
      await expect((await open(failing)).next()).rejects.toThrow('read failed');
      expect(ret).toHaveBeenCalledTimes(1);

      // return() lands first, the read then rejects: done, source closed once.
      let rejectRead!: () => void;
      const ret2 = jest.fn(async () => ({ done: true as const, value: undefined }));
      const iter = await open({
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<unknown>>((resolve, reject) => {
                rejectRead = () => reject(new Error('late read failure'));
              }),
            return: ret2,
          }),
        }),
      });
      const pending = iter.next();
      await iter.return?.();
      rejectRead();
      await expect(pending).resolves.toMatchObject({ done: true });
      expect(ret2).toHaveBeenCalledTimes(1);
    });

    it('shares the cleanup guard across iterator views', async () => {
      const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
      const schema = makeSchema();
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
          }
        }
      `);
      const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      // The raw node result (before the executor's projection mapper) is the
      // iterable whose views share one source iterator.
      const result = await executeQueryPlan(schema, buildQueryPlan(schema, operation, {}), {
        document,
        context: {
          pubsub: {
            subscribe: () => ({
              [Symbol.asyncIterator]: () => ({
                next: () => new Promise<IteratorResult<unknown>>(() => {}),
                return: ret,
              }),
            }),
          },
        },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const first = result[Symbol.asyncIterator]();
      const second = result[Symbol.asyncIterator]();
      await first.return?.();
      await second.return?.();
      expect(ret).toHaveBeenCalledTimes(1);
    });

    it('does not terminate again when a hydration rejects after return()', async () => {
      let rejectLookup!: () => void;
      let lookupStarted!: () => void;
      const started = new Promise<void>(resolve => (lookupStarted = resolve));
      const reviews = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
          }
          type Query {
            reviewById(id: ID!): Review
          }
        `,
      });
      const schema = makeSchema([
        {
          schema: reviews,
          name: 'reviews',
          merge: {
            Review: {
              selectionSet: '{ id }',
              fieldName: 'reviewById',
              resolve: () =>
                new Promise((resolve, reject) => {
                  rejectLookup = () => reject(new Error('late failure'));
                  lookupStarted();
                }),
            },
          },
        },
      ]);
      const ret = jest.fn(async () => ({ done: true as const, value: undefined }));
      let sent = false;
      const pubsub = {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<unknown>> =>
              sent
                ? new Promise(() => {})
                : ((sent = true), { done: false, value: { id: '1', review: { id: '1' } } }),
            return: ret,
          }),
        }),
      };
      const result = await getBackboneExecutorBySchema(schema)({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              review {
                content
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      const pending = iter.next();
      await started;
      await iter.return?.();
      rejectLookup();
      await expect(pending).resolves.toMatchObject({ done: true });
      expect(ret).toHaveBeenCalledTimes(1);
    });
  });

  describe('request-level failures', () => {
    const makeExecutor = (filterBy?: string) => {
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Product {
            id: ID!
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
              byId(id: ID!): Product! @resolveTo(pubsubTopic: "t", ${
                filterBy ? `filterBy: "${filterBy}"` : ''
              })
            }
          `,
        ],
      });
      return getBackboneExecutorBySchema(schema);
    };
    const document = parse(/* GraphQL */ `
      subscription {
        byId(id: "1") {
          id
        }
      }
    `);

    it('returns PUBSUB_MISSING as a result when context.pubsub is absent', async () => {
      const result = await makeExecutor()({ document, context: {} });
      expect(isAsyncIterable(result)).toBe(false);
      expect(result).toMatchObject({
        data: null,
        errors: [
          {
            message: expect.stringContaining('requires context.pubsub'),
            extensions: { code: 'PUBSUB_MISSING' },
          },
        ],
      });
    });

    it('returns PUBSUB_FILTERBY_PARSE as a result for an invalid filterBy', async () => {
      await using pubsub = new MemPubSub();
      const result = await makeExecutor('(')({ document, context: { pubsub } });
      expect(isAsyncIterable(result)).toBe(false);
      expect(result).toMatchObject({
        data: null,
        errors: [{ extensions: { code: 'PUBSUB_FILTERBY_PARSE' } }],
      });
    });

    it('returns argument coercion failures as a result', async () => {
      await using pubsub = new MemPubSub();
      const result = await makeExecutor()({
        document: parse(/* GraphQL */ `
          subscription {
            byId(id: { nope: true }) {
              id
            }
          }
        `),
        context: { pubsub },
      });
      expect(isAsyncIterable(result)).toBe(false);
      expect(result).toMatchObject({
        data: null,
        errors: [{ message: expect.stringContaining('id') }],
      });
    });

    it('rejects invalid directive variables before pubsub.subscribe', async () => {
      let subscribed = false;
      const pubsub = {
        subscribe: () => {
          subscribed = true;
          return {
            [Symbol.asyncIterator]: () => ({
              next: async () => ({ done: true as const, value: undefined }),
              return: async () => ({ done: true as const, value: undefined }),
            }),
          };
        },
      };
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Product {
            id: ID!
            value: String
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
              event: Product! @resolveTo(pubsubTopic: "t")
            }
          `,
        ],
      });
      const result = await getBackboneExecutorBySchema(schema)({
        document: parse(/* GraphQL */ `
          subscription ($hide: Boolean!) {
            event {
              value @skip(if: $hide)
            }
          }
        `),
        variables: { hide: 'no' },
        context: { pubsub },
      });
      expect(isAsyncIterable(result)).toBe(false);
      expect(subscribed).toBe(false);
      expect(result).toMatchObject({
        errors: [
          {
            message: expect.stringContaining('Variable "$hide"'),
            extensions: { http: { status: 400 } },
          },
        ],
      });
      expect('data' in (result as object)).toBe(false);
    });
  });

  describe('nested gateway-local @resolveTo nodes on event payloads', () => {
    function makeNestedLocalSchema(
      opts: {
        mergeProduct?: boolean;
        mergeReview?: boolean;
        onProductLookup?: (id: string) => void;
        onAuthorLookup?: (id: string, lang?: string | null) => void;
        onAuthorsBatch?: (ids: string[]) => void;
      } = {},
    ) {
      const products = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Event {
            id: ID!
          }
          type ProductEvent implements Event {
            id: ID!
            authorId: ID
          }
          type OtherEvent implements Event {
            id: ID!
            note: String
          }
          union EventUnion = ProductEvent | OtherEvent
          type Details {
            authorId: ID
          }
          type Profile {
            id: ID!
            bio: String
          }
          type Review {
            id: ID!
          }
          type OrderItem {
            sku: ID!
          }
          type Order {
            id: ID!
            items: [OrderItem!]!
          }
          type Product {
            id: ID!
            name: String!
            authorId: ID
            details: Details
            review: Review
            profile(lang: String!): Profile
            subProduct: Product
          }
          type Query {
            productById(id: ID!): Product
          }
        `,
        resolvers: {
          Query: {
            productById: (_: unknown, { id }: { id: string }) => {
              opts.onProductLookup?.(id);
              return {
                id,
                name: `stored-${id}`,
                authorId: `a-${id}`,
                review: { id: `r-${id}` },
              };
            },
          },
          Product: {
            profile: (parent: { id: string }, { lang }: { lang: string }) => ({
              id: `${lang}-${parent.id}`,
              bio: `Bio-${lang}-${parent.id}`,
            }),
          },
        },
      });
      const reviews = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
            authorId: ID
          }
          type Query {
            reviewById(id: ID!): Review
          }
        `,
        resolvers: {
          Query: {
            reviewById: (_: unknown, { id }: { id: string }) => ({
              id,
              content: `content-${id}`,
              authorId: `a-${id}`,
            }),
          },
        },
      });
      const authors = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Author {
            id: ID!
            name: String!
          }
          type Query {
            authorById(id: ID!, lang: String): Author
            authorsByIds(ids: [ID!]!): [Author!]!
            summary(name: String!): String
          }
        `,
        resolvers: {
          Query: {
            authorById: (_: unknown, { id, lang }: { id: string; lang?: string | null }) => {
              opts.onAuthorLookup?.(id, lang);
              if (id === 'boom') {
                throw new Error('author lookup failed');
              }
              return {
                id,
                name: lang ? `Author-${id}-${lang}` : `Author-${id}`,
              };
            },
            authorsByIds: (_: unknown, { ids }: { ids: string[] }) => {
              opts.onAuthorsBatch?.(ids);
              return ids.map(id => ({ id, name: `BatchAuthor-${id}` }));
            },
            summary: (_: unknown, { name }: { name: string }) => `Summary(${name})`,
          },
        },
      });
      const bios = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Author {
            id: ID!
            bio: String!
          }
          type Query {
            authorBio(id: ID!): Author
          }
        `,
        resolvers: {
          Query: {
            authorBio: (_: unknown, { id }: { id: string }) => ({
              id,
              bio: `Bio-${id}`,
            }),
          },
        },
      });
      return stitchSchemas({
        subschemas: [
          {
            schema: products,
            name: 'products',
            ...(opts.mergeProduct
              ? {
                  merge: {
                    Product: {
                      selectionSet: '{ id }',
                      fieldName: 'productById',
                      args: ({ id }: { id: string }) => ({ id }),
                    },
                  },
                }
              : {}),
          },
          {
            schema: reviews,
            name: 'reviews',
            ...(opts.mergeReview
              ? {
                  merge: {
                    Review: {
                      selectionSet: '{ id }',
                      fieldName: 'reviewById',
                      args: ({ id }: { id: string }) => ({ id }),
                    },
                  },
                }
              : {}),
          },
          {
            schema: authors,
            name: 'authors',
          },
          {
            schema: bios,
            name: 'bios',
            merge: {
              Author: {
                selectionSet: '{ id }',
                fieldName: 'authorBio',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
        ],
        resolvers: {
          Product: {
            computedTag: (parent: { id: string }) => {
              if (parent.id === 'throw-tag') {
                throw new Error('computedTag failed');
              }
              if (parent.id === 'throw-located') {
                throw new GraphQLError('located tag failed', { path: ['lookup'] });
              }
              if (parent.id === 'throw-nested-located') {
                throw new GraphQLError('nested located tag failed', {
                  path: ['computedTag', 'inner'],
                });
              }
              return `tag-${parent.id}`;
            },
            asyncTag: async (parent: { id: string }) => {
              await new Promise(resolve => setTimeout(resolve, 15));
              return `async-${parent.id}`;
            },
            fixedSlotDetails: (parent: { authorId?: string }) => {
              const obj: Record<string, unknown> = { authorId: parent.authorId ?? 'a-fixed' };
              Object.defineProperty(obj, 'author', {
                value: null,
                writable: true,
                enumerable: true,
                configurable: false,
              });
              return obj;
            },
          },
        },
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            directive @pubsubOperation(
              pubsubTopic: String!
              filterBy: String
              result: String
            ) on FIELD_DEFINITION
            extend schema {
              subscription: Subscription
            }
            extend type Product {
              author(lang: String): Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}", lang: "{args.lang}" }
                )
              authorSummary: String
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "summary"
                  sourceArgs: { name: "{root.author.name}" }
                )
              reviewAuthor: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.review.authorId}" }
                )
              trSummary: String
                @resolveTo(
                  requiredSelectionSet: "{ profile(lang: \\"tr\\") { id } }"
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "summary"
                  sourceArgs: { name: "{root.profile.id}" }
                )
              tagSummary: String
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "summary"
                  sourceArgs: { name: "{root.asyncTag}" }
                )
              asyncTag: String
              fixedSlotDetails: Details
              computedTag: String
            }
            extend type Details {
              author(lang: String): Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}", lang: "{args.lang}" }
                )
            }
            extend type Review {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}" }
                )
            }
            extend type ProductEvent {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}" }
                )
            }
            extend type OrderItem {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorsByIds"
                  keysArg: "ids"
                  keyField: "sku"
                  valueKeyField: "id"
                )
            }
            type Subscription {
              newProduct: Product! @resolveTo(pubsubTopic: "new_product")
              newProducts: [Product!]! @resolveTo(pubsubTopic: "new_products")
              newGroups: [[Product!]!]! @resolveTo(pubsubTopic: "new_groups")
              newEvent: Event! @resolveTo(pubsubTopic: "new_event")
              newUnionEvent: EventUnion! @resolveTo(pubsubTopic: "new_union_event")
              orderCreated: Order! @resolveTo(pubsubTopic: "order_created")
              pubsubProduct: Product! @pubsubOperation(pubsubTopic: "pubsub_product")
            }
          `,
        ],
      });
    }

    async function firstEvent(
      schema: GraphQLSchema,
      document: string,
      topic: string,
      payload: unknown,
      variables?: Record<string, any>,
    ) {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(schema);
      const result = await executor({
        document: parse(document),
        variables,
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      setTimeout(() => pubsub.publish(topic, payload), 0);
      const next = await iter.next();
      await iter.return?.();
      return next.value as ExecutionResult;
    }

    it.each([
      ['{ id: name key: id }', { id: 'EventDesk', key: '7' }],
      ['{ id: name author { name } }', { id: 'EventDesk', author: { name: 'Author-a-7' } }],
    ])('returns the client field when it takes the key name: %s', async (selection, newProduct) => {
      const event = await firstEvent(
        makeNestedLocalSchema({ mergeProduct: true }),
        `subscription { newProduct ${selection} }`,
        'new_product',
        { id: '7', name: 'EventDesk' },
      );
      expect(event).toEqual({ data: { newProduct } });
    });

    it('resolves nested @resolveTo on a non-merged subscription payload', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              name
              author {
                id
                name
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', authorId: 'a1' },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          name: 'Desk',
          author: { id: 'a1', name: 'Author-a1' },
        },
      });
    });

    it('resolves nested @resolveTo on a merged payload while keeping event leaves', async () => {
      const productLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          mergeProduct: true,
          onProductLookup: id => productLookups.push(id),
        }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              name
              author {
                id
                name
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'EventDesk', authorId: 'a1' },
      );
      expect(event.errors).toBeUndefined();
      expect(productLookups).toEqual([]);
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          name: 'EventDesk',
          author: { id: 'a1', name: 'Author-a1' },
        },
      });
    });

    it('hydrates missing @resolveTo key deps from merged subschema before running the local node', async () => {
      const productLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          mergeProduct: true,
          onProductLookup: id => productLookups.push(id),
        }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              name
              author {
                id
                name
              }
            }
          }
        `,
        'new_product',
        { id: '7', name: 'EventDesk' },
      );
      expect(event.errors).toBeUndefined();
      expect(productLookups).toEqual(['7']);
      expect(event.data).toEqual({
        newProduct: {
          id: '7',
          name: 'EventDesk',
          author: { id: 'a-7', name: 'Author-a-7' },
        },
      });
    });

    it('resolves @resolveTo inside non-merged intermediate objects and merged nested objects', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema({ mergeProduct: true, mergeReview: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              name
              details {
                author {
                  id
                  name
                }
              }
              review {
                id
                content
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '10', name: 'EventDesk', details: { authorId: 'd10' } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '10',
          name: 'EventDesk',
          details: { author: { id: 'd10', name: 'Author-d10' } },
          review: {
            id: 'r-10',
            content: 'content-r-10',
            author: { id: 'a-r-10', name: 'Author-a-r-10' },
          },
        },
      });
    });

    it('runs batched @resolveTo (keysArg/keyField) across list items in a single subgraph call', async () => {
      const batches: string[][] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          onAuthorsBatch: ids => batches.push(ids),
        }),
        /* GraphQL */ `
          subscription {
            orderCreated {
              id
              items {
                sku
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'order_created',
        { id: 'o1', items: [{ sku: 's1' }, { sku: 's2' }] },
      );
      expect(event.errors).toBeUndefined();
      expect(batches).toEqual([['s1', 's2']]);
      expect(event.data).toEqual({
        orderCreated: {
          id: 'o1',
          items: [
            { sku: 's1', author: { id: 's1', name: 'BatchAuthor-s1' } },
            { sku: 's2', author: { id: 's2', name: 'BatchAuthor-s2' } },
          ],
        },
      });
    });

    it('resolves nested @resolveTo on a list-valued subscription root', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProducts {
              id
              author {
                id
                name
              }
            }
          }
        `,
        'new_products',
        Object.freeze([
          Object.freeze({ id: '1', name: 'A', authorId: 'a1' }),
          Object.freeze({ id: '2', name: 'B', authorId: 'a2' }),
        ]),
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProducts: [
          { id: '1', author: { id: 'a1', name: 'Author-a1' } },
          { id: '2', author: { id: 'a2', name: 'Author-a2' } },
        ],
      });
    });

    it('resolves @resolveTo under interface and union inline fragments', async () => {
      const schema = makeNestedLocalSchema();
      const interfaceEvent = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newEvent {
              id
              ... on ProductEvent {
                author {
                  id
                  name
                }
              }
              ... on OtherEvent {
                note
              }
            }
          }
        `,
        'new_event',
        { __typename: 'ProductEvent', id: '1', authorId: 'a1' },
      );
      expect(interfaceEvent.errors).toBeUndefined();
      expect(interfaceEvent.data).toEqual({
        newEvent: { id: '1', author: { id: 'a1', name: 'Author-a1' } },
      });

      const unionEvent = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newUnionEvent {
              __typename
              ... on ProductEvent {
                id
                author {
                  id
                  name
                }
              }
              ... on OtherEvent {
                id
                note
              }
            }
          }
        `,
        'new_union_event',
        { __typename: 'ProductEvent', id: '2', authorId: 'a2' },
      );
      expect(unionEvent.errors).toBeUndefined();
      expect(unionEvent.data).toEqual({
        newUnionEvent: {
          __typename: 'ProductEvent',
          id: '2',
          author: { id: 'a2', name: 'Author-a2' },
        },
      });

      const otherUnionEvent = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newUnionEvent {
              __typename
              ... on ProductEvent {
                id
                author {
                  id
                  name
                }
              }
              ... on OtherEvent {
                id
                note
              }
            }
          }
        `,
        'new_union_event',
        { __typename: 'OtherEvent', id: '3', note: 'hello' },
      );
      expect(otherUnionEvent.errors).toBeUndefined();
      expect(otherUnionEvent.data).toEqual({
        newUnionEvent: { __typename: 'OtherEvent', id: '3', note: 'hello' },
      });
    });

    it('resolves @resolveTo under aliased nested parents and keeps sibling aliases isolated', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            p: newProduct {
              id
              d1: details {
                writer: author(lang: "en") {
                  name
                }
              }
              d2: details {
                writer: author(lang: "tr") {
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', details: { authorId: 'a1' } },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        p: {
          id: '1',
          d1: { writer: { name: 'Author-a1-en' } },
          d2: { writer: { name: 'Author-a1-tr' } },
        },
      });
    });

    it('does not leak an aliased parent into another selection sharing the alias name', async () => {
      const doc = /* GraphQL */ `
        subscription {
          newProduct {
            details: review {
              author {
                name
              }
            }
            d: details {
              author {
                name
              }
            }
          }
        }
      `;
      const absentDetails = await firstEvent(makeNestedLocalSchema(), doc, 'new_product', {
        id: '3',
        name: 'Desk',
        review: { id: '3', authorId: 'a3' },
      });
      expect(absentDetails.errors).toBeUndefined();
      expect(absentDetails.data).toEqual({
        newProduct: {
          details: { author: { name: 'Author-a3' } },
          d: null,
        },
      });

      const bothPresent = await firstEvent(makeNestedLocalSchema(), doc, 'new_product', {
        id: '3',
        name: 'Desk',
        review: { id: '3', authorId: 'a-review' },
        details: { authorId: 'a-details' },
      });
      expect(bothPresent.errors).toBeUndefined();
      expect(bothPresent.data).toEqual({
        newProduct: {
          details: { author: { name: 'Author-a-review' } },
          d: { author: { name: 'Author-a-details' } },
        },
      });
    });

    it('runs merged follow-ups after @resolveTo and chained sibling @resolveTo nodes', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              author {
                id
                name
                bio
              }
              authorSummary
              computedTag
            }
          }
        `,
        'new_product',
        { id: '5', name: 'Desk', authorId: 'a5' },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '5',
          author: { id: 'a5', name: 'Author-a5', bio: 'Bio-a5' },
          authorSummary: 'Summary(Author-a5)',
          computedTag: 'tag-5',
        },
      });
    });

    it('does not mutate frozen or shared nested payloads when running local nodes', async () => {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeNestedLocalSchema());
      const document = parse(/* GraphQL */ `
        subscription {
          newProduct {
            id
            details {
              author {
                id
                name
              }
            }
          }
        }
      `);
      const open = async () => {
        const result = await executor({ document, context: { pubsub } });
        assertAsyncIterable<ExecutionResult>(result);
        return result[Symbol.asyncIterator]();
      };
      const [a, b] = [await open(), await open()];
      const payload = Object.freeze({
        id: '9',
        name: 'Desk',
        details: Object.freeze({ authorId: 'a9' }),
      });
      setTimeout(() => pubsub.publish('new_product', payload), 0);
      const [first, second] = await Promise.all([a.next(), b.next()]);
      for (const step of [first, second]) {
        expect(step.value).toEqual({
          data: {
            newProduct: { id: '9', details: { author: { id: 'a9', name: 'Author-a9' } } },
          },
        });
      }
      expect(payload.details).toEqual({ authorId: 'a9' });
      await a.return?.();
      await b.return?.();
    });

    it('skips nested @resolveTo when gated off by @include', async () => {
      const authorLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          onAuthorLookup: id => authorLookups.push(id),
        }),
        /* GraphQL */ `
          subscription ($withAuthor: Boolean!) {
            newProduct {
              id
              author @include(if: $withAuthor) {
                id
                name
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', authorId: 'a1' },
        { withAuthor: false },
      );
      expect(event.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(event.data).toEqual({ newProduct: { id: '1' } });
    });

    it('surfaces errors from a failing nested @resolveTo without killing the stream', async () => {
      await using pubsub = new MemPubSub();
      const executor = getBackboneExecutorBySchema(makeNestedLocalSchema());
      const result = await executor({
        document: parse(/* GraphQL */ `
          subscription {
            newProduct {
              id
              author {
                id
                name
              }
            }
          }
        `),
        context: { pubsub },
      });
      assertAsyncIterable<ExecutionResult>(result);
      const iter = result[Symbol.asyncIterator]();
      setTimeout(() => {
        pubsub.publish('new_product', { id: '1', name: 'Bad', authorId: 'boom' });
        pubsub.publish('new_product', { id: '2', name: 'Good', authorId: 'a2' });
      }, 0);
      const first = await iter.next();
      expect(first.done).toBe(false);
      expect(first.value?.data).toEqual({ newProduct: { id: '1', author: null } });
      expect(first.value?.errors?.[0]?.message).toContain('author lookup failed');
      expect(first.value?.errors?.[0]?.path).toEqual(['newProduct', 'author']);

      const second = await iter.next();
      expect(second).toMatchObject({
        done: false,
        value: {
          data: { newProduct: { id: '2', author: { id: 'a2', name: 'Author-a2' } } },
        },
      });
      expect(second.value?.errors).toBeUndefined();
      await iter.return?.();
    });

    it('resolves nested @resolveTo on @pubsubOperation subscriptions too', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            pubsubProduct {
              id
              author {
                id
                name
              }
            }
          }
        `,
        'pubsub_product',
        { id: '4', name: 'Chair', authorId: 'a4' },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        pubsubProduct: { id: '4', author: { id: 'a4', name: 'Author-a4' } },
      });
    });

    it('carries non-local parent field @skip/@include gates into continuation nodes', async () => {
      const authorLookups: string[] = [];
      const schema = makeNestedLocalSchema({
        onAuthorLookup: id => authorLookups.push(id),
      });

      const literalSkipped = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details @skip(if: true) {
                author {
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', details: { authorId: 'a1' } },
      );
      expect(literalSkipped.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(literalSkipped.data).toEqual({ newProduct: { id: '1' } });

      const varDoc = /* GraphQL */ `
        subscription ($withDetails: Boolean!) {
          newProduct {
            id
            details @include(if: $withDetails) {
              author {
                name
              }
            }
          }
        }
      `;
      const varFalse = await firstEvent(
        schema,
        varDoc,
        'new_product',
        { id: '1', name: 'Desk', details: { authorId: 'a1' } },
        { withDetails: false },
      );
      expect(varFalse.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(varFalse.data).toEqual({ newProduct: { id: '1' } });

      const varTrue = await firstEvent(
        schema,
        varDoc,
        'new_product',
        { id: '1', name: 'Desk', details: { authorId: 'a1' } },
        { withDetails: true },
      );
      expect(varTrue.errors).toBeUndefined();
      expect(authorLookups).toEqual(['a1']);
      expect(varTrue.data).toEqual({
        newProduct: { id: '1', details: { author: { name: 'Author-a1' } } },
      });

      authorLookups.length = 0;
      const ungatedSibling = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details @skip(if: true) {
                author {
                  name
                }
              }
              details {
                author {
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', details: { authorId: 'a2' } },
      );
      expect(ungatedSibling.errors).toBeUndefined();
      expect(authorLookups).toEqual(['a2']);
      expect(ungatedSibling.data).toEqual({
        newProduct: { id: '1', details: { author: { name: 'Author-a2' } } },
      });
    });

    it('preserves enclosing fragment type conditions on nested inline and named spreads', async () => {
      const authorLookups: string[] = [];
      const eventsSub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Event {
            id: ID!
            authorId: ID
          }
          type ProductEvent implements Event {
            id: ID!
            authorId: ID
          }
          type OtherEvent implements Event {
            id: ID!
            authorId: ID
            note: String
          }
          type Query {
            _empty: String
          }
        `,
      });
      const authorsSub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Author {
            id: ID!
            name: String!
          }
          type Query {
            authorById(id: ID!): Author
          }
        `,
        resolvers: {
          Query: {
            authorById: (_: unknown, { id }: { id: string }) => {
              authorLookups.push(id);
              return { id, name: `Author-${id}` };
            },
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          { schema: eventsSub, name: 'events' },
          { schema: authorsSub, name: 'authors' },
        ],
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            extend schema {
              subscription: Subscription
            }
            extend interface Event {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}" }
                )
            }
            extend type ProductEvent {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}" }
                )
            }
            extend type OtherEvent {
              author: Author
                @resolveTo(
                  sourceName: "authors"
                  sourceTypeName: "Query"
                  sourceFieldName: "authorById"
                  sourceArgs: { id: "{root.authorId}" }
                )
            }
            type Subscription {
              newEvent: Event! @resolveTo(pubsubTopic: "new_event")
            }
          `,
        ],
      });

      const inlineDoc = /* GraphQL */ `
        subscription {
          newEvent {
            id
            ... on ProductEvent {
              ... on Event {
                author {
                  id
                  name
                }
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;
      const namedDoc = /* GraphQL */ `
        fragment EventAuthor on Event {
          author {
            id
            name
          }
        }
        subscription {
          newEvent {
            id
            ... on ProductEvent {
              ...EventAuthor
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;

      for (const doc of [inlineDoc, namedDoc]) {
        authorLookups.length = 0;
        const other = await firstEvent(schema, doc, 'new_event', {
          __typename: 'OtherEvent',
          id: '2',
          authorId: 'should-not-fetch',
          note: 'hi',
        });
        expect(other.errors).toBeUndefined();
        expect(authorLookups).toEqual([]);
        expect(other.data).toEqual({ newEvent: { id: '2', note: 'hi' } });

        const prod = await firstEvent(schema, doc, 'new_event', {
          __typename: 'ProductEvent',
          id: '1',
          authorId: 'a1',
        });
        expect(prod.errors).toBeUndefined();
        expect(authorLookups).toEqual(['a1']);
        expect(prod.data).toEqual({
          newEvent: { id: '1', author: { id: 'a1', name: 'Author-a1' } },
        });
      }
    });

    it('hydrates composite dependencies beneath non-merged event parents', async () => {
      const productLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          mergeProduct: false,
          mergeReview: true,
          onProductLookup: id => productLookups.push(id),
        }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              reviewAuthor {
                id
                name
              }
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', review: { id: 'r1' } },
      );
      expect(event.errors).toBeUndefined();
      expect(productLookups).toEqual([]);
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          reviewAuthor: { id: 'a-r1', name: 'Author-a-r1' },
        },
      });
    });

    it('clears a shadowing alias slot when the selected source is missing', async () => {
      const authorLookups: string[] = [];
      const schema = makeNestedLocalSchema({
        onAuthorLookup: id => authorLookups.push(id),
      });

      const aliasOnly = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              details: review {
                author {
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '3', name: 'Desk', details: { authorId: 'from-details' } },
      );
      expect(aliasOnly.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(aliasOnly.data).toEqual({ newProduct: { details: null } });

      const withSibling = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              details: review {
                author {
                  name
                }
              }
              d: details {
                author {
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '3', name: 'Desk', details: { authorId: 'from-details' } },
      );
      expect(withSibling.errors).toBeUndefined();
      expect(authorLookups).toEqual(['from-details']);
      expect(withSibling.data).toEqual({
        newProduct: {
          details: null,
          d: { author: { name: 'Author-from-details' } },
        },
      });
    });

    it('materializes prepared fields without assigning through getter-only publisher accessors', async () => {
      const detailsValue = Object.freeze({ authorId: 'a-getter' });
      const payload: Record<string, unknown> = { id: '11', name: 'Desk' };
      Object.defineProperty(payload, 'details', {
        get: () => detailsValue,
        enumerable: true,
        configurable: false,
      });
      Object.freeze(payload);

      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details {
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'new_product',
        payload,
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '11',
          details: { author: { id: 'a-getter', name: 'Author-a-getter' } },
        },
      });
      const desc = Object.getOwnPropertyDescriptor(payload, 'details');
      expect(typeof desc?.get).toBe('function');
      expect(desc?.set).toBeUndefined();
    });

    it('respects fragment @include gates before extracting hydration dependencies', async () => {
      const productLookups: string[] = [];
      const schema = makeNestedLocalSchema({
        mergeProduct: true,
        onProductLookup: id => productLookups.push(id),
      });
      const doc = /* GraphQL */ `
        subscription ($enabled: Boolean!) {
          newProduct {
            id
            ... on Product @include(if: $enabled) {
              author {
                id
                name
              }
            }
          }
        }
      `;

      const disabled = await firstEvent(
        schema,
        doc,
        'new_product',
        { id: '7', name: 'Desk' },
        { enabled: false },
      );
      expect(disabled.errors).toBeUndefined();
      expect(productLookups).toEqual([]);
      expect(disabled.data).toEqual({ newProduct: { id: '7' } });

      const enabled = await firstEvent(
        schema,
        doc,
        'new_product',
        { id: '7', name: 'Desk' },
        { enabled: true },
      );
      expect(enabled.errors).toBeUndefined();
      expect(productLookups).toEqual(['7']);
      expect(enabled.data).toEqual({
        newProduct: {
          id: '7',
          author: { id: 'a-7', name: 'Author-a-7' },
        },
      });
    });

    it('hydrates argued @resolveTo dependencies separately from client fields with other arguments', async () => {
      const productLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          mergeProduct: true,
          onProductLookup: id => productLookups.push(id),
        }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              profile(lang: "en") {
                bio
              }
              trSummary
            }
          }
        `,
        'new_product',
        { id: '1', name: 'Desk', profile: { id: 'en-1', bio: 'Hello EN' } },
      );
      expect(event.errors).toBeUndefined();
      expect(productLookups).toEqual(['1']);
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          profile: { bio: 'Hello EN' },
          trSummary: 'Summary(tr-1)',
        },
      });
    });

    it('isolates argued @resolveTo dependencies across repeated selections of the same nested parent', async () => {
      const productLookups: string[] = [];
      const event = await firstEvent(
        makeNestedLocalSchema({
          mergeProduct: true,
          onProductLookup: id => productLookups.push(id),
        }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              subProduct {
                id
                profile(lang: "en") {
                  bio
                }
              }
              subProduct {
                trSummary
              }
            }
          }
        `,
        'new_product',
        {
          id: '1',
          name: 'Outer',
          subProduct: { id: '2', name: 'Inner', profile: { id: 'en-2', bio: 'Hello EN 2' } },
        },
      );
      expect(event.errors).toBeUndefined();
      expect(productLookups).toContain('2');
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          subProduct: {
            id: '2',
            profile: { bio: 'Hello EN 2' },
            trSummary: 'Summary(tr-2)',
          },
        },
      });
    });

    it('expands nested list layers before running local nodes on event payloads', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newGroups {
              id
              author {
                id
                name
              }
            }
          }
        `,
        'new_groups',
        [[{ id: '1', name: 'A', authorId: 'a1' }], [{ id: '2', name: 'B', authorId: 'a2' }]],
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newGroups: [
          [{ id: '1', author: { id: 'a1', name: 'Author-a1' } }],
          [{ id: '2', author: { id: 'a2', name: 'Author-a2' } }],
        ],
      });
    });

    it('reports nested Island errors at the concrete event path including list indices', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProducts {
              id
              computedTag
            }
          }
        `,
        'new_products',
        [
          { id: '1', name: 'Ok' },
          { id: 'throw-tag', name: 'Bad' },
        ],
      );
      expect(event.data).toEqual({
        newProducts: [
          { id: '1', computedTag: 'tag-1' },
          { id: 'throw-tag', computedTag: null },
        ],
      });
      expect(event.errors).toHaveLength(1);
      expect(event.errors?.[0]?.message).toBe('computedTag failed');
      expect(event.errors?.[0]?.path).toEqual(['newProducts', 1, 'computedTag']);
    });

    it('writes resolved local-node values as own data properties over getter-only accessors', async () => {
      const details: Record<string, unknown> = { authorId: 'a12' };
      Object.defineProperty(details, 'author', {
        get: () => null,
        enumerable: true,
        configurable: false,
      });
      Object.freeze(details);
      const payload = Object.freeze({ id: '12', name: 'Desk', details });

      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details {
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'new_product',
        payload,
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '12',
          details: { author: { id: 'a12', name: 'Author-a12' } },
        },
      });
      const desc = Object.getOwnPropertyDescriptor(details, 'author');
      expect(typeof desc?.get).toBe('function');
      expect(desc?.set).toBeUndefined();
    });

    it('rebases located GraphQLErrors thrown by nested Islands onto each concrete event path', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProducts {
              id
              computedTag
            }
          }
        `,
        'new_products',
        [
          { id: '1', name: 'Ok' },
          { id: 'throw-located', name: 'Located' },
          { id: 'throw-nested-located', name: 'NestedLocated' },
        ],
      );
      expect(event.data).toEqual({
        newProducts: [
          { id: '1', computedTag: 'tag-1' },
          { id: 'throw-located', computedTag: null },
          { id: 'throw-nested-located', computedTag: null },
        ],
      });
      expect(event.errors).toHaveLength(2);
      expect(event.errors?.[0]?.message).toBe('located tag failed');
      expect(event.errors?.[0]?.path).toEqual(['newProducts', 1, 'computedTag']);
      expect(event.errors?.[1]?.message).toBe('nested located tag failed');
      expect(event.errors?.[1]?.path).toEqual(['newProducts', 2, 'computedTag', 'inner']);
    });

    it('updates non-configurable writable data properties returned by an Island without throwing', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              fixedSlotDetails {
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'new_product',
        { id: '13', name: 'Desk', authorId: 'a13' },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '13',
          fixedSlotDetails: {
            author: { id: 'a13', name: 'Author-a13' },
          },
        },
      });
    });

    it('waits for an asynchronous sibling Island write before running a @resolveTo node that reads it', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema(),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              tagSummary
              asyncTag
            }
          }
        `,
        'new_product',
        { id: '14', name: 'Desk' },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '14',
          tagSummary: 'Summary(async-14)',
          asyncTag: 'async-14',
        },
      });
    });

    it('resolves repeated isolation chains to one final alias when a nested selection uses a reserved __mesh_rss_ alias', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema({ mergeProduct: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              profile(lang: "en") {
                bio
              }
              trSummary
              subProduct {
                id
                __mesh_rss_profile: profile(lang: "en") {
                  bio
                }
                trSummary
              }
            }
          }
        `,
        'new_product',
        {
          id: '1',
          name: 'Outer',
          profile: { id: 'en-1', bio: 'Hello EN 1' },
          subProduct: { id: '2', name: 'Inner', profile: { id: 'en-2', bio: 'Hello EN 2' } },
        },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '1',
          profile: { bio: 'Hello EN 1' },
          trSummary: 'Summary(tr-1)',
          subProduct: {
            id: '2',
            __mesh_rss_profile: { bio: 'Hello EN 2' },
            trSummary: 'Summary(tr-2)',
          },
        },
      });
    });

    it('hydrates a single aliased field from its schema field when the alias shadows another schema field', async () => {
      const event = await firstEvent(
        makeNestedLocalSchema({ mergeReview: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details: review {
                id
                content
                author {
                  id
                  name
                }
              }
            }
          }
        `,
        'new_product',
        {
          id: '10',
          name: 'Desk',
          details: { authorId: 'from-details' },
          review: { id: 'r10' },
        },
      );
      expect(event.errors).toBeUndefined();
      expect(event.data).toEqual({
        newProduct: {
          id: '10',
          details: {
            id: 'r10',
            content: 'content-r10',
            author: { id: 'a-r10', name: 'Author-a-r10' },
          },
        },
      });
    });

    it('resolves typeless abstract event parents via resolveType and isTypeOf for guarded nodes', async () => {
      const authorLookups: string[] = [];
      const makeTypedEventSchema = (resolvers: Record<string, any>) => {
        const eventsSub = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            interface Event {
              id: ID!
              authorId: ID
            }
            type ProductEvent implements Event {
              id: ID!
              authorId: ID
            }
            type OtherEvent implements Event {
              id: ID!
              authorId: ID
              note: String
            }
            type Envelope {
              id: ID!
              event: Event!
            }
            type Query {
              _empty: String
            }
          `,
        });
        const authorsSub = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Author {
              id: ID!
              name: String!
            }
            type Query {
              authorById(id: ID!): Author
            }
          `,
          resolvers: {
            Query: {
              authorById: (_: unknown, { id }: { id: string }) => {
                authorLookups.push(id);
                return { id, name: `Author-${id}` };
              },
            },
          },
        });
        return stitchSchemas({
          subschemas: [
            { schema: eventsSub, name: 'events' },
            { schema: authorsSub, name: 'authors' },
          ],
          typeDefs: [
            RESOLVE_TO_TYPEDEFS,
            /* GraphQL */ `
              extend schema {
                subscription: Subscription
              }
              extend interface Event {
                author: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorById"
                    sourceArgs: { id: "{root.authorId}" }
                  )
              }
              extend type ProductEvent {
                author: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorById"
                    sourceArgs: { id: "{root.authorId}" }
                  )
              }
              extend type OtherEvent {
                author: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorById"
                    sourceArgs: { id: "{root.authorId}" }
                  )
              }
              type Subscription {
                newEvent: Event! @resolveTo(pubsubTopic: "new_event")
                newEnvelope: Envelope! @resolveTo(pubsubTopic: "new_envelope")
              }
            `,
          ],
          resolvers,
        });
      };

      const rootDoc = /* GraphQL */ `
        subscription {
          newEvent {
            __typename
            id
            ... on ProductEvent {
              ... on Event {
                author {
                  id
                  name
                }
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;

      const resolverConfigs = [
        {
          Event: {
            __resolveType: (val: { kind?: string }) =>
              val.kind === 'product' ? 'ProductEvent' : val.kind === 'other' ? 'OtherEvent' : null,
          },
        },
        {
          Event: {
            __resolveType: async (val: { kind?: string }) =>
              val.kind === 'product' ? 'ProductEvent' : val.kind === 'other' ? 'OtherEvent' : null,
          },
        },
        {
          ProductEvent: {
            __isTypeOf: (val: { kind?: string }) => val.kind === 'product',
          },
          OtherEvent: {
            __isTypeOf: async (val: { kind?: string }) => val.kind === 'other',
          },
        },
      ];

      for (const resolvers of resolverConfigs) {
        const schema = makeTypedEventSchema(resolvers);

        authorLookups.length = 0;
        const prod = await firstEvent(schema, rootDoc, 'new_event', {
          kind: 'product',
          id: '1',
          authorId: 'a1',
        });
        expect(prod.errors).toBeUndefined();
        expect(authorLookups).toEqual(['a1']);
        expect(prod.data).toEqual({
          newEvent: {
            __typename: 'ProductEvent',
            id: '1',
            author: { id: 'a1', name: 'Author-a1' },
          },
        });

        authorLookups.length = 0;
        const other = await firstEvent(schema, rootDoc, 'new_event', {
          kind: 'other',
          id: '2',
          authorId: 'should-not-fetch',
          note: 'skip-me',
        });
        expect(other.errors).toBeUndefined();
        expect(authorLookups).toEqual([]);
        expect(other.data).toEqual({
          newEvent: {
            __typename: 'OtherEvent',
            id: '2',
            note: 'skip-me',
          },
        });

        // Unknown typeless payload still cannot bypass the ProductEvent guard,
        // and Event! without a concrete runtime type is an execution error.
        authorLookups.length = 0;
        const unknown = await firstEvent(schema, rootDoc, 'new_event', {
          id: '3',
          authorId: 'unknown-should-not-fetch',
        });
        expect(authorLookups).toEqual([]);
        expect(unknown.data).toBeNull();
        expect(unknown.errors?.length).toBeGreaterThan(0);
        expect(unknown.errors?.[0]?.path).toEqual(['newEvent']);
      }

      // Nested typeless abstract field inside an event payload.
      const nestedSchema = makeTypedEventSchema(resolverConfigs[1]!);
      const nestedDoc = /* GraphQL */ `
        subscription {
          newEnvelope {
            id
            event {
              __typename
              id
              ... on ProductEvent {
                ... on Event {
                  author {
                    id
                    name
                  }
                }
              }
              ... on OtherEvent {
                note
              }
            }
          }
        }
      `;

      authorLookups.length = 0;
      const nestedProd = await firstEvent(nestedSchema, nestedDoc, 'new_envelope', {
        id: 'env-1',
        event: { kind: 'product', id: 'p1', authorId: 'a9' },
      });
      expect(nestedProd.errors).toBeUndefined();
      expect(authorLookups).toEqual(['a9']);
      expect(nestedProd.data).toEqual({
        newEnvelope: {
          id: 'env-1',
          event: {
            __typename: 'ProductEvent',
            id: 'p1',
            author: { id: 'a9', name: 'Author-a9' },
          },
        },
      });

      authorLookups.length = 0;
      const nestedOther = await firstEvent(nestedSchema, nestedDoc, 'new_envelope', {
        id: 'env-2',
        event: { kind: 'other', id: 'o2', authorId: 'skip', note: 'nested-other' },
      });
      expect(nestedOther.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(nestedOther.data).toEqual({
        newEnvelope: {
          id: 'env-2',
          event: {
            __typename: 'OtherEvent',
            id: 'o2',
            note: 'nested-other',
          },
        },
      });
    });

    it('includes parent list indices in nested nullable type-resolution error paths', async () => {
      const eventsSub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Event {
            id: ID!
            related: [Event]
          }
          type ProductEvent implements Event {
            id: ID!
            related: [Event]
          }
          type Query {
            _empty: String
          }
        `,
      });
      const schema = stitchSchemas({
        subschemas: [{ schema: eventsSub, name: 'events' }],
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            extend schema {
              subscription: Subscription
            }
            type Subscription {
              newEvents: [Event!]! @resolveTo(pubsubTopic: "new_events")
            }
          `,
        ],
        resolvers: {
          Event: {
            __resolveType: (val: { kind?: string }) => {
              if (val.kind === 'product') {
                return 'ProductEvent';
              }
              throw new Error('resolveType failed');
            },
          },
        },
      });
      const result = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newEvents {
              id
              related {
                id
              }
            }
          }
        `,
        'new_events',
        [
          {
            kind: 'product',
            id: '0',
            related: [{ kind: 'product', id: 'ok' }, { id: 'bad' }],
          },
        ],
      );
      expect(result.data).toEqual({
        newEvents: [
          {
            id: '0',
            related: [{ id: 'ok' }, null],
          },
        ],
      });
      expect(result.errors?.map(e => e.path)).toEqual([['newEvents', 0, 'related', 1]]);
      expect(result.errors?.[0]?.message).toContain('resolveType failed');
    });

    it('canonicalizes reordered object arguments without skipping list order during dependency checks', async () => {
      const productLookups: Array<{ id: string; filter: unknown }> = [];
      const productsSub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          input ProfileItem {
            k1: Int!
            k2: Int!
          }
          input ProfileNested {
            x: String!
            y: String!
          }
          input ProfileFilter {
            a: Int!
            b: Int!
            nested: ProfileNested!
            items: [ProfileItem!]!
          }
          type Profile {
            id: ID!
            bio: String!
          }
          type Product {
            id: ID!
            profile(filter: ProfileFilter!): Profile
          }
          type Query {
            productById(id: ID!): Product
          }
        `,
        resolvers: {
          Query: {
            productById: (_: unknown, { id }: { id: string }) => ({ id }),
          },
          Product: {
            profile: (parent: { id: string }, { filter }: { filter: unknown }) => {
              productLookups.push({ id: parent.id, filter });
              return { id: `fetched-${parent.id}`, bio: 'Fetched Bio' };
            },
          },
        },
      });
      const summarySub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            summarize(profileId: ID!): String!
          }
        `,
        resolvers: {
          Query: {
            summarize: (_: unknown, { profileId }: { profileId: string }) =>
              `Summary(${profileId})`,
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: productsSub,
            name: 'products',
            merge: {
              Product: {
                selectionSet: '{ id }',
                fieldName: 'productById',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          { schema: summarySub, name: 'summary' },
        ],
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            extend schema {
              subscription: Subscription
            }
            extend type Product {
              summary: String!
                @resolveTo(
                  sourceName: "summary"
                  sourceTypeName: "Query"
                  sourceFieldName: "summarize"
                  requiredSelectionSet: """
                  {
                    profile(
                      filter: {
                        items: [{ k1: 1, k2: 2 }, { k1: 3, k2: 4 }]
                        nested: { x: "1", y: "2" }
                        b: 2
                        a: 1
                      }
                    ) {
                      id
                    }
                  }
                  """
                  sourceArgs: { profileId: "{root.profile.id}" }
                )
            }
            type Subscription {
              newProduct: Product! @resolveTo(pubsubTopic: "new_product")
            }
          `,
        ],
      });

      // Same object fields in different order (top-level, nested, and inside list items):
      // payload already satisfies profile { id bio }, so zero extra lookups happen.
      productLookups.length = 0;
      const reorderedObjects = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              profile(
                filter: {
                  a: 1
                  b: 2
                  nested: { y: "2", x: "1" }
                  items: [{ k2: 2, k1: 1 }, { k2: 4, k1: 3 }]
                }
              ) {
                bio
              }
              summary
            }
          }
        `,
        'new_product',
        { id: '1', profile: { id: 'p-inline', bio: 'Inline Bio' } },
      );
      expect(reorderedObjects.errors).toBeUndefined();
      expect(productLookups).toEqual([]);
      expect(reorderedObjects.data).toEqual({
        newProduct: {
          id: '1',
          profile: { bio: 'Inline Bio' },
          summary: 'Summary(p-inline)',
        },
      });

      // Swapped list order must NOT match: dependency hydrates separately.
      productLookups.length = 0;
      const reorderedList = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              profile(
                filter: {
                  a: 1
                  b: 2
                  nested: { x: "1", y: "2" }
                  items: [{ k1: 3, k2: 4 }, { k1: 1, k2: 2 }]
                }
              ) {
                bio
              }
              summary
            }
          }
        `,
        'new_product',
        { id: '2', profile: { id: 'p-client', bio: 'Client Bio' } },
      );
      expect(reorderedList.errors).toBeUndefined();
      expect(productLookups).toHaveLength(1);
      expect(productLookups[0]?.filter).toMatchObject({
        items: [
          { k1: 1, k2: 2 },
          { k1: 3, k2: 4 },
        ],
      });
      expect(reorderedList.data).toEqual({
        newProduct: {
          id: '2',
          profile: { bio: 'Client Bio' },
          summary: 'Summary(fetched-2)',
        },
      });
    });

    it('hydrates when a repeated client selection has nested argument mismatches', async () => {
      const profileLookups: Array<{ id: string; filter: unknown; limit?: number }> = [];
      const productsSub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          input ProfileFilter {
            a: Int!
            b: Int!
          }
          type Friend {
            id: ID!
          }
          type Profile {
            id: ID!
            bio: String!
            friends(limit: Int!): [Friend!]!
          }
          type Product {
            id: ID!
            profile(filter: ProfileFilter!): Profile
          }
          type Query {
            productById(id: ID!): Product
          }
        `,
        resolvers: {
          Query: {
            productById: (_: unknown, { id }: { id: string }) => ({ id }),
          },
          Product: {
            profile: (parent: { id: string }, { filter }: { filter: unknown }) => {
              profileLookups.push({ id: parent.id, filter });
              return {
                id: `fetched-${parent.id}`,
                bio: 'Fetched Bio',
                friends: Array.from({ length: 10 }, (_, i) => ({ id: `f${i + 1}` })),
              };
            },
          },
        },
      });
      const summarySub = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            summarize(profileId: ID!): String!
          }
        `,
        resolvers: {
          Query: {
            summarize: (_: unknown, { profileId }: { profileId: string }) =>
              `Summary(${profileId})`,
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: productsSub,
            name: 'products',
            merge: {
              Product: {
                selectionSet: '{ id }',
                fieldName: 'productById',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          { schema: summarySub, name: 'summary' },
        ],
        typeDefs: [
          RESOLVE_TO_TYPEDEFS,
          /* GraphQL */ `
            extend schema {
              subscription: Subscription
            }
            extend type Product {
              summary: String!
                @resolveTo(
                  sourceName: "summary"
                  sourceTypeName: "Query"
                  sourceFieldName: "summarize"
                  requiredSelectionSet: """
                  {
                    profile(filter: { b: 2, a: 1 }) {
                      friends(limit: 10) {
                        id
                      }
                    }
                  }
                  """
                  sourceArgs: { profileId: "{root.profile.id}" }
                )
            }
            type Subscription {
              newProduct: Product! @resolveTo(pubsubTopic: "new_product")
            }
          `,
        ],
      });

      profileLookups.length = 0;
      const result = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              profile(filter: { a: 1, b: 2 }) {
                bio
              }
              profile(filter: { a: 1, b: 2 }) {
                friends(limit: 1) {
                  id
                }
              }
              summary
            }
          }
        `,
        'new_product',
        {
          id: '9',
          profile: {
            id: 'p-inline',
            bio: 'Inline Bio',
            friends: [{ id: 'f1' }],
          },
        },
      );
      expect(result.errors).toBeUndefined();
      // First matching profile has only bio; second has friends(limit:1) while
      // the dependency needs friends(limit:10). Must hydrate, not skip.
      expect(profileLookups.length).toBeGreaterThanOrEqual(1);
      expect(result.data?.newProduct).toMatchObject({
        id: '9',
        summary: expect.stringContaining('Summary('),
      });
    });

    it('preserves ancestor fragment type guards across nested non-merged, merged, abstract, and batched nodes', async () => {
      const authorLookups: string[] = [];
      const batchAuthorLookups: string[][] = [];
      const makeGuardedDescentSchema = (opts?: { mergeDetails?: boolean }) => {
        const eventsSub = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Details {
              id: ID!
              authorId: ID
            }
            interface ChildNode {
              id: ID!
            }
            type ConcreteChild implements ChildNode {
              id: ID!
              authorId: ID
            }
            interface Event {
              id: ID!
              details: Details
              child: ChildNode
            }
            type ProductEvent implements Event {
              id: ID!
              details: Details
              child: ChildNode
            }
            type OtherEvent implements Event {
              id: ID!
              details: Details
              child: ChildNode
              note: String
            }
            type Query {
              detailsById(id: ID!): Details
            }
          `,
          resolvers: {
            Query: {
              detailsById: (_: unknown, { id }: { id: string }) => ({
                id,
                authorId: `hydrated-${id}`,
              }),
            },
          },
        });
        const authorsSub = makeExecutableSchema({
          typeDefs: /* GraphQL */ `
            type Author {
              id: ID!
              name: String!
            }
            type Query {
              authorById(id: ID!): Author
              authorsByIds(ids: [ID!]!): [Author!]!
            }
          `,
          resolvers: {
            Query: {
              authorById: (_: unknown, { id }: { id: string }) => {
                authorLookups.push(id);
                return { id, name: `Author-${id}` };
              },
              authorsByIds: (_: unknown, { ids }: { ids: string[] }) => {
                batchAuthorLookups.push(ids);
                return ids.map(id => ({ id, name: `Author-${id}` }));
              },
            },
          },
        });
        return stitchSchemas({
          subschemas: [
            {
              schema: eventsSub,
              name: 'events',
              ...(opts?.mergeDetails
                ? {
                    merge: {
                      Details: {
                        selectionSet: '{ id }',
                        fieldName: 'detailsById',
                        args: ({ id }: { id: string }) => ({ id }),
                      },
                    },
                  }
                : {}),
            },
            { schema: authorsSub, name: 'authors' },
          ],
          typeDefs: [
            RESOLVE_TO_TYPEDEFS,
            /* GraphQL */ `
              extend schema {
                subscription: Subscription
              }
              extend type Details {
                author: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorById"
                    sourceArgs: { id: "{root.authorId}" }
                  )
                batchedAuthor: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorsByIds"
                    keyField: "authorId"
                    keysArg: "ids"
                    valueKeyField: "id"
                  )
              }
              extend type ConcreteChild {
                author: Author
                  @resolveTo(
                    sourceName: "authors"
                    sourceTypeName: "Query"
                    sourceFieldName: "authorById"
                    sourceArgs: { id: "{root.authorId}" }
                  )
              }
              type Subscription {
                newEvent: Event! @resolveTo(pubsubTopic: "new_event")
                newEvents: [Event!]! @resolveTo(pubsubTopic: "new_events")
              }
            `,
          ],
        });
      };

      const sharedDetailsDoc = /* GraphQL */ `
        subscription {
          newEvent {
            id
            details {
              authorId
            }
            ... on ProductEvent {
              details {
                author {
                  id
                  name
                }
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;

      const fragmentOnlyDetailsDoc = /* GraphQL */ `
        subscription {
          newEvent {
            id
            ... on ProductEvent {
              details {
                author {
                  id
                  name
                }
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;

      for (const mergeDetails of [false, true]) {
        const schema = makeGuardedDescentSchema({ mergeDetails });

        for (const doc of [sharedDetailsDoc, fragmentOnlyDetailsDoc]) {
          authorLookups.length = 0;
          const other = await firstEvent(schema, doc, 'new_event', {
            __typename: 'OtherEvent',
            id: '2',
            details: { id: 'd2', authorId: 'should-not-fetch' },
            note: 'other-note',
          });
          expect(other.errors).toBeUndefined();
          expect(authorLookups).toEqual([]);
          expect(other.data).toEqual({
            newEvent:
              doc === sharedDetailsDoc
                ? { id: '2', details: { authorId: 'should-not-fetch' }, note: 'other-note' }
                : { id: '2', note: 'other-note' },
          });

          authorLookups.length = 0;
          const prod = await firstEvent(schema, doc, 'new_event', {
            __typename: 'ProductEvent',
            id: '1',
            details: mergeDetails ? { id: 'd1' } : { id: 'd1', authorId: 'a1' },
          });
          const expectedAuthorId = mergeDetails ? 'hydrated-d1' : 'a1';
          expect(prod.errors).toBeUndefined();
          expect(authorLookups).toEqual([expectedAuthorId]);
          expect(prod.data).toEqual({
            newEvent: {
              id: '1',
              details: {
                ...(doc === sharedDetailsDoc ? { authorId: expectedAuthorId } : {}),
                author: { id: expectedAuthorId, name: `Author-${expectedAuthorId}` },
              },
            },
          });
        }
      }

      // Abstract child descent keeps the enclosing ProductEvent ancestor guard.
      const schema = makeGuardedDescentSchema();
      const abstractChildDoc = /* GraphQL */ `
        subscription {
          newEvent {
            id
            ... on ProductEvent {
              child {
                ... on ConcreteChild {
                  author {
                    id
                    name
                  }
                }
              }
            }
            ... on OtherEvent {
              note
            }
          }
        }
      `;

      authorLookups.length = 0;
      const otherAbstractChild = await firstEvent(schema, abstractChildDoc, 'new_event', {
        __typename: 'OtherEvent',
        id: 'o1',
        child: { __typename: 'ConcreteChild', id: 'c1', authorId: 'skip-child' },
        note: 'skip',
      });
      expect(otherAbstractChild.errors).toBeUndefined();
      expect(authorLookups).toEqual([]);
      expect(otherAbstractChild.data).toEqual({ newEvent: { id: 'o1', note: 'skip' } });

      authorLookups.length = 0;
      const prodAbstractChild = await firstEvent(schema, abstractChildDoc, 'new_event', {
        __typename: 'ProductEvent',
        id: 'p1',
        child: { __typename: 'ConcreteChild', id: 'c2', authorId: 'a2' },
      });
      expect(prodAbstractChild.errors).toBeUndefined();
      expect(authorLookups).toEqual(['a2']);
      expect(prodAbstractChild.data).toEqual({
        newEvent: {
          id: 'p1',
          child: { author: { id: 'a2', name: 'Author-a2' } },
        },
      });

      // Mixed event list with batched @resolveTo only packs ProductEvent keys.
      batchAuthorLookups.length = 0;
      const mixedList = await firstEvent(
        schema,
        /* GraphQL */ `
          subscription {
            newEvents {
              id
              ... on ProductEvent {
                details {
                  batchedAuthor {
                    id
                    name
                  }
                }
              }
              ... on OtherEvent {
                note
              }
            }
          }
        `,
        'new_events',
        [
          {
            __typename: 'OtherEvent',
            id: 'e1',
            details: { id: 'd1', authorId: 'skip-batch' },
            note: 'n1',
          },
          {
            __typename: 'ProductEvent',
            id: 'e2',
            details: { id: 'd2', authorId: 'b2' },
          },
        ],
      );
      expect(mixedList.errors).toBeUndefined();
      expect(batchAuthorLookups).toEqual([['b2']]);
      expect(mixedList.data).toEqual({
        newEvents: [
          { id: 'e1', note: 'n1' },
          { id: 'e2', details: { batchedAuthor: { id: 'b2', name: 'Author-b2' } } },
        ],
      });
    });

    it('preserves hydrated slots and original sibling values for multi-alias and swapped shadowing aliases', async () => {
      // Multi-alias shadowing on a merged stub: details: review + other: review.
      const multiAliasEvent = await firstEvent(
        makeNestedLocalSchema({ mergeReview: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details: review {
                id
                content
                author {
                  id
                  name
                }
              }
              other: review {
                id
              }
            }
          }
        `,
        'new_product',
        {
          id: '10',
          name: 'Desk',
          details: { authorId: 'from-details' },
          review: { id: 'r10' },
        },
      );
      expect(multiAliasEvent.errors).toBeUndefined();
      expect(multiAliasEvent.data).toEqual({
        newProduct: {
          id: '10',
          details: {
            id: 'r10',
            content: 'content-r10',
            author: { id: 'a-r10', name: 'Author-a-r10' },
          },
          other: {
            id: 'r10',
          },
        },
      });

      // Swapped aliases on a non-merged parent: details: review + review: details.
      const swappedEvent = await firstEvent(
        makeNestedLocalSchema({ mergeReview: false }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details: review {
                id
                author {
                  id
                  name
                }
              }
              review: details {
                authorId
              }
            }
          }
        `,
        'new_product',
        {
          id: '11',
          name: 'Chair',
          details: { authorId: 'from-details' },
          review: { id: 'r11', authorId: 'from-review' },
        },
      );
      expect(swappedEvent.errors).toBeUndefined();
      expect(swappedEvent.data).toEqual({
        newProduct: {
          id: '11',
          details: {
            id: 'r11',
            author: { id: 'from-review', name: 'Author-from-review' },
          },
          review: {
            authorId: 'from-details',
          },
        },
      });

      // Combined: merged multi-alias shadowing + swapped sibling alias.
      const combinedEvent = await firstEvent(
        makeNestedLocalSchema({ mergeReview: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details: review {
                id
                content
                author {
                  id
                  name
                }
              }
              review: details {
                authorId
              }
              other: review {
                id
              }
            }
          }
        `,
        'new_product',
        {
          id: '12',
          name: 'Lamp',
          details: { authorId: 'from-details' },
          review: { id: 'r12' },
        },
      );
      expect(combinedEvent.errors).toBeUndefined();
      expect(combinedEvent.data).toEqual({
        newProduct: {
          id: '12',
          details: {
            id: 'r12',
            content: 'content-r12',
            author: { id: 'a-r12', name: 'Author-a-r12' },
          },
          review: {
            authorId: 'from-details',
          },
          other: {
            id: 'r12',
          },
        },
      });

      // Missing review still rejects the publisher's unrelated details slot.
      const missingReview = await firstEvent(
        makeNestedLocalSchema({ mergeReview: true }),
        /* GraphQL */ `
          subscription {
            newProduct {
              id
              details: review {
                id
                author {
                  id
                  name
                }
              }
              other: review {
                id
              }
            }
          }
        `,
        'new_product',
        {
          id: '13',
          name: 'Table',
          details: { authorId: 'from-details' },
        },
      );
      expect(missingReview.errors).toBeUndefined();
      expect(missingReview.data).toEqual({
        newProduct: {
          id: '13',
          details: null,
          other: null,
        },
      });
    });
  });
});
