import {
  GraphQLInterfaceType,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type GraphQLResolveInfo,
} from 'graphql';
import { isPromise } from '@whatwg-node/promise-helpers';
import { resolveAbstractObjectType } from '../../../src/backbone/execute/resolveAbstractType';

describe('resolveAbstractObjectType isTypeOf ordering and rejections', () => {
  const info = {} as GraphQLResolveInfo;

  function makeSchema(opts: { first: () => unknown; second: () => unknown }): {
    schema: GraphQLSchema;
    abstractType: GraphQLInterfaceType;
    Second: GraphQLObjectType;
  } {
    const Event = new GraphQLInterfaceType({
      name: 'Event',
      fields: { id: { type: GraphQLString } },
    });
    const First = new GraphQLObjectType({
      name: 'First',
      interfaces: [Event],
      fields: { id: { type: GraphQLString } },
      isTypeOf: opts.first as any,
    });
    const Second = new GraphQLObjectType({
      name: 'Second',
      interfaces: [Event],
      fields: { id: { type: GraphQLString } },
      isTypeOf: opts.second as any,
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: { _empty: { type: GraphQLString } },
      }),
      types: [Event, First, Second],
    });
    return { schema, abstractType: Event, Second };
  }

  it('accepts a later synchronous isTypeOf without waiting on an earlier pending promise', async () => {
    let settle!: (v: boolean) => void;
    const pending = new Promise<boolean>(resolve => {
      settle = resolve;
    });
    const { schema, abstractType, Second } = makeSchema({
      first: () => pending,
      second: () => true,
    });
    const resolved = resolveAbstractObjectType(schema, abstractType, { id: '1' }, {}, info);
    expect(isPromise(resolved)).toBe(false);
    expect(resolved).toBe(Second);
    settle(false);
    await pending;
  });

  it('surfaces a later pending rejection without waiting on an earlier promise', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let settleFirst!: (v: boolean) => void;
      const first = new Promise<boolean>(resolve => {
        settleFirst = resolve;
      });
      let rejectSecond!: (err: Error) => void;
      const second = new Promise<boolean>((_resolve, reject) => {
        rejectSecond = reject;
      });
      const { schema, abstractType } = makeSchema({
        first: () => first,
        second: () => second,
      });
      const pending = resolveAbstractObjectType(schema, abstractType, { id: '1' }, {}, info);
      expect(isPromise(pending)).toBe(true);
      rejectSecond(new Error('second-isTypeOf-failed'));
      await expect(pending).rejects.toThrow('second-isTypeOf-failed');
      settleFirst(true);
      await new Promise<void>(resolve => {
        setImmediate(resolve);
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('surfaces an earlier match rejection when a later predicate rejects after a match', async () => {
    let settleFirst!: (v: boolean) => void;
    const first = new Promise<boolean>(resolve => {
      settleFirst = resolve;
    });
    let rejectSecond!: (err: Error) => void;
    const second = new Promise<boolean>((_resolve, reject) => {
      rejectSecond = reject;
    });
    const { schema, abstractType } = makeSchema({
      first: () => first,
      second: () => second,
    });
    const pending = resolveAbstractObjectType(schema, abstractType, { id: '1' }, {}, info);
    expect(isPromise(pending)).toBe(true);
    settleFirst(true);
    rejectSecond(new Error('second-isTypeOf-failed'));
    await expect(pending).rejects.toThrow('second-isTypeOf-failed');
  });

  it('propagates a rejected isTypeOf when there is no synchronous match', async () => {
    const { schema, abstractType } = makeSchema({
      first: () => Promise.reject(new Error('first-isTypeOf-failed')),
      second: () => Promise.resolve(false),
    });
    const pending = resolveAbstractObjectType(schema, abstractType, { id: '1' }, {}, info);
    expect(isPromise(pending)).toBe(true);
    await expect(pending).rejects.toThrow('first-isTypeOf-failed');
  });
});
