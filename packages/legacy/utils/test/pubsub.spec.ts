/* eslint-disable import/no-extraneous-dependencies */
import { buildSchema, parse } from 'graphql';
import { MemPubSub } from '@graphql-hive/pubsub';
import { processDirectives } from '@graphql-mesh/transport-connect';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { assertAsyncIterable } from '../../testing/utils';

describe('Hive PubSub (MemPubSub)', () => {
  it('should handle topics properly', async () => {
    const randomTopicName = Date.now().toString();
    const pubSub = new MemPubSub();
    const randomValues = new Array(10).fill(0).map(() => Date.now());

    globalThis.process?.nextTick(() => {
      for (const value of randomValues) {
        void pubSub.publish(randomTopicName, value);
      }
    });

    const collectedValues: number[] = [];
    for await (const value of pubSub.subscribe(randomTopicName)) {
      collectedValues.push(value);
      if (collectedValues.length === randomValues.length) {
        break;
      }
    }

    expect(collectedValues).toMatchObject(randomValues);
  });
});

describe('pubsub directive execution', () => {
  it('plans @pubsubOperation without installing a classic subscriber', async () => {
    await using pubsub = new MemPubSub();
    const schema = stitchSchemas({
      typeDefs: parse(/* GraphQL */ `
        directive @pubsubOperation(
          pubsubTopic: String!
          filterBy: String
          result: String
        ) on FIELD_DEFINITION
        type Query {
          ok: String
        }
        type Subscription {
          itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
        }
      `),
    });
    expect(schema.getSubscriptionType()!.getFields().itemCreated.subscribe).toBeUndefined();

    const result = await getBackboneExecutorBySchema(schema)({
      context: { pubsub },
      document: parse(/* GraphQL */ `
        subscription {
          itemCreated
        }
      `),
    });
    assertAsyncIterable(result);
    const iter = result[Symbol.asyncIterator]();
    const next = iter.next();
    await pubsub.publish('item_created', 'hello');
    await expect(next).resolves.toMatchObject({
      done: false,
      value: { data: { itemCreated: 'hello' } },
    });
    await iter.return?.();
  });

  it('does not install classic subscribe for @pubsubOperation (planned node owns it)', () => {
    const schema = buildSchema(/* GraphQL */ `
      directive @link(url: String!, import: [String]) repeatable on SCHEMA
      directive @pubsubOperation(
        subgraph: String
        pubsubTopic: String!
        selection: String
      ) on FIELD_DEFINITION
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])

      type Query {
        ok: String
      }
      type Subscription {
        itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
      }
    `);

    const executable = processDirectives(schema, {});
    const field = executable.getSubscriptionType()!.getFields().itemCreated;
    expect(field.subscribe).toBeUndefined();
  });
});
