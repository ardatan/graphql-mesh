import { GraphQLError, GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import { IncrementalReceiver } from '../src/IncrementalReceiver.js';
import { RECEIVER_SYMBOL } from '../src/symbols.js';

function makeReceiver(fieldName = 'product') {
  const schema = new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: { product: { type: GraphQLString } },
    }),
  });
  return new IncrementalReceiver({
    fieldName,
    subschema: schema,
    targetSchema: schema,
    operation: 'query',
    info: {
      path: { key: fieldName, prev: undefined, typename: 'Query' },
    },
  } as any);
}

describe('IncrementalReceiver', () => {
  it('resolves v0.2 incremental ids to pending paths before merge', async () => {
    const receiver = makeReceiver();
    const root: Record<string, any> = { id: '1' };
    receiver.attachTo(root);

    const waiter = receiver.requestField(root, 'name');

    receiver.handleChunk({
      pending: [{ id: '0', path: ['product'] }],
      hasNext: true,
    } as any);
    receiver.handleChunk({
      incremental: [{ id: '0', data: { name: 'Widget' } }],
      hasNext: false,
    } as any);

    await expect(waiter).resolves.toBe('Widget');
    expect(root.name).toBe('Widget');
  });

  it('does not merge patches with unknown v0.2 ids at the root', async () => {
    const receiver = makeReceiver();
    const root: Record<string, any> = { id: '1' };
    receiver.attachTo(root);
    receiver.handleChunk({
      incremental: [{ id: 'missing', data: { name: 'nope' } }],
      hasNext: false,
    } as any);
    expect(root.name).toBeUndefined();
  });

  it('attaches the receiver to streamed object items', () => {
    const receiver = makeReceiver('items');
    // Production attaches to the delegated field value (the list itself).
    const list: any[] = [];
    receiver.attachTo(list);

    receiver.handleChunk({
      incremental: [
        {
          path: ['items', 0],
          items: [{ id: 'a', __typename: 'Item' }],
        },
      ],
      hasNext: false,
    } as any);

    expect(list[0][RECEIVER_SYMBOL]).toBe(receiver);
  });

  it('inserts missing list items from accumulated snapshots', async () => {
    const receiver = makeReceiver('items');
    const list: any[] = [{ id: 'a' }];
    receiver.attachTo(list);

    const streamed = receiver.streamList(list);
    const iter = streamed[Symbol.asyncIterator]();

    // Index 0 is already present on the attached list.
    await expect(iter.next()).resolves.toMatchObject({ value: { id: 'a' }, done: false });

    receiver.handleChunk({
      data: {
        items: [{ id: 'a' }, { id: 'b' }],
      },
      hasNext: false,
    } as any);

    await expect(iter.next()).resolves.toMatchObject({ value: { id: 'b' }, done: false });
    expect(list[1][RECEIVER_SYMBOL]).toBe(receiver);
  });

  it('routes error-only patches to identity-based field waiters', async () => {
    const receiver = makeReceiver();
    const root: Record<string, any> = { id: '1' };
    receiver.attachTo(root);
    const waiter = receiver.requestField(root, 'name');

    receiver.handleChunk({
      incremental: [
        {
          path: ['product'],
          errors: [new GraphQLError('boom', { path: ['product', 'name'] })],
        },
      ],
      hasNext: false,
    } as any);

    const result = await waiter;
    expect(result).toBeInstanceOf(GraphQLError);
    expect((result as GraphQLError).message).toBe('boom');
  });

  it('delivers a streamed item error to a reader that is already waiting', async () => {
    const receiver = makeReceiver('items');
    const list: any[] = ['a'];
    receiver.attachTo(list);
    const iter = receiver.streamList(list)[Symbol.asyncIterator]();
    await iter.next();
    const pending = iter.next();

    receiver.handleChunk({
      incremental: [
        {
          path: ['items', 1],
          items: [null],
          errors: [new GraphQLError('bad item', { path: ['items', 1] })],
        },
      ],
      hasNext: false,
    } as any);

    const delivered = await pending;
    expect(delivered.value).toBeInstanceOf(GraphQLError);
    expect((delivered.value as GraphQLError).message).toBe('bad item');
  });

  it('locates nested errors relative to the patch path', () => {
    const receiver = makeReceiver();
    const root: Record<string, any> = { id: '1' };
    receiver.attachTo(root);

    receiver.handleChunk({
      incremental: [
        {
          path: ['product'],
          data: { profile: { name: null } },
          errors: [new GraphQLError('bad name', { path: ['product', 'profile', 'name'] })],
        },
      ],
      hasNext: false,
    } as any);

    expect(root.profile.name).toBeInstanceOf(GraphQLError);
    expect(root.profile.name.message).toBe('bad name');
  });

  it('writes a descendant item error onto an own field', () => {
    const receiver = makeReceiver('items');
    const list: any[] = [{}];
    receiver.attachTo(list);
    receiver.handleChunk({
      incremental: [
        {
          path: ['items', 1],
          items: [{ profile: { name: null } }],
          errors: [new GraphQLError('bad name', { path: ['items', 1, 'profile', 'name'] })],
        },
      ],
      hasNext: false,
    } as any);
    expect(list[1].profile.name).toBeInstanceOf(GraphQLError);
    expect(list[1].profile.name.message).toBe('bad name');
  });

  it.each(['constructor', 'prototype'])(
    'writes a streamed item error onto the own %s field',
    fieldName => {
      const receiver = makeReceiver('items');
      const list: any[] = [{}];
      receiver.attachTo(list);
      const item = Object.create(null);
      item.id = 'b';
      item[fieldName] = null;
      receiver.handleChunk({
        incremental: [
          {
            path: ['items', 1],
            items: [item],
            errors: [new GraphQLError('bad label', { path: ['items', 1, fieldName] })],
          },
        ],
        hasNext: false,
      } as any);
      expect(list[1][fieldName]).toBeInstanceOf(GraphQLError);
      expect(list[1][fieldName].message).toBe('bad label');
    },
  );

  it('does not follow a prototype key in a streamed item error path', () => {
    const receiver = makeReceiver('items');
    const list: any[] = [{}];
    receiver.attachTo(list);
    const marker = `reviewMarker_${Date.now()}`;
    try {
      receiver.handleChunk({
        incremental: [
          {
            path: ['items', 1],
            items: [{}],
            errors: [new GraphQLError('polluted', { path: ['items', 1, '__proto__', marker] })],
          },
        ],
        hasNext: false,
      } as any);
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, marker)).toBe(false);
      expect(({} as any)[marker]).toBeUndefined();
    } finally {
      delete (Object.prototype as any)[marker];
    }
  });
});
