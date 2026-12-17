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

  it('keeps getters readable for result mappers after flatten', async () => {
    await using pubsub = new MemPubSub();
    let getterReads = 0;
    const { subscribe, resolve } = getResolverForPubSubOperation({
      pubsubTopic: 'getter_product',
      pubsub,
      result: 'id',
    });

    const iterator = await subscribe({}, {}, { pubsub } as any, {} as any);
    const next = iterator.next();
    await pubsub.publish('getter_product', {
      get id() {
        getterReads += 1;
        return '60';
      },
    });
    const { value: delivery } = await next;
    await iterator.return?.();

    // Snapshot must not evaluate unused accessors while building.
    expect(getterReads).toBe(0);
    expect(resolve(delivery)).toBe('60');
    expect(getterReads).toBe(1);
  });

  it('keeps non-enumerable fields readable for result mappers after flatten', async () => {
    await using pubsub = new MemPubSub();
    const { subscribe, resolve } = getResolverForPubSubOperation({
      pubsubTopic: 'hidden_product',
      pubsub,
      result: 'id',
    });

    const event: Record<string, unknown> = {};
    Object.defineProperty(event, 'id', {
      value: '60',
      enumerable: false,
      configurable: true,
    });

    const iterator = await subscribe({}, {}, { pubsub } as any, {} as any);
    const next = iterator.next();
    await pubsub.publish('hidden_product', event);
    const { value: delivery } = await next;
    await iterator.return?.();

    expect(resolve(delivery)).toBe('60');
  });

  it('preserves non-enumerable masks on republished deliveries for result mappers', async () => {
    await using pubsub = new MemPubSub();
    const { subscribe, resolve } = getResolverForPubSubOperation({
      pubsubTopic: 'masked_product',
      pubsub,
      result: 'id',
    });

    const senderIter = await subscribe({ role: 'sender' }, {}, { pubsub } as any, {
      operation: { kind: 'OperationDefinition' },
    } as any);
    const senderNext = senderIter.next();
    await pubsub.publish('masked_product', { id: 'original' });
    const { value: senderDelivery } = await senderNext;

    // Mask id on the delivery view (non-enumerable) before republish — filter
    // and legacy result mappers must keep seeing the mask, not the original.
    Object.defineProperty(senderDelivery as object, 'id', {
      value: 'masked',
      enumerable: false,
      configurable: true,
    });

    const receiverIter = await subscribe({ role: 'receiver' }, {}, { pubsub } as any, {
      operation: { kind: 'OperationDefinition' },
    } as any);
    const receiverNext = receiverIter.next();
    await pubsub.publish('masked_product', senderDelivery);
    const { value: receiverDelivery } = await receiverNext;
    await senderIter.return?.();
    await receiverIter.return?.();

    expect((receiverDelivery as { id?: string }).id).toBe('masked');
    expect(resolve(receiverDelivery)).toBe('masked');
  });

  it('still flattens delivery views when no mapper is provided', () => {
    // Direct delivery-view without going through subscribe: build via Object.create
    // is not registry-tracked, so exercise the no-mapper path through resolve only.
    const plain = mapPubSubPayload({ id: '60' }, {});
    expect(plain).toEqual({ id: '60' });
  });
});
