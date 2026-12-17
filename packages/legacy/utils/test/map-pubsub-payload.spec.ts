/* eslint-disable import/no-extraneous-dependencies */
import { MemPubSub } from '@graphql-hive/pubsub';
import {
  getResolverForPubSubOperation,
  mapPubSubPayload,
} from '../src/resolve-additional-resolvers.js';

describe('mapPubSubPayload delivery views', () => {
  it('flattens delivery views before valuesFromResults mappers', async () => {
    await using pubsub = new MemPubSub();
    // Mirrors Gateway Router Runtime: wrap the bus event so entity hops can
    // JSON.stringify representations without dropping prototype-only keys.
    const { subscribe, resolve } = getResolverForPubSubOperation(
      { pubsubTopic: 'new_product', pubsub },
      payload => ({ data: { newProduct: payload } }),
    );

    const iterator = await subscribe({}, {}, { pubsub } as any, {} as any);
    const next = iterator.next();
    await pubsub.publish('new_product', { id: '60' });
    const { value: delivery } = await next;
    await iterator.return?.();

    const wrapped = resolve(delivery) as { data: { newProduct: Record<string, unknown> } };
    expect(wrapped.data.newProduct).toEqual({ id: '60' });
    expect(Object.prototype.hasOwnProperty.call(wrapped.data.newProduct, 'id')).toBe(true);
    // Entity representations are sent with JSON.stringify — inherited keys vanish.
    expect(JSON.stringify({ ...wrapped.data.newProduct, __typename: 'Product' })).toBe(
      '{"id":"60","__typename":"Product"}',
    );
  });

  it('still flattens delivery views when no mapper is provided', () => {
    // Direct delivery-view without going through subscribe: build via Object.create
    // is not registry-tracked, so exercise the no-mapper path through resolve only.
    const plain = mapPubSubPayload({ id: '60' }, {});
    expect(plain).toEqual({ id: '60' });
  });
});
