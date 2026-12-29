import { routerDeepMerge } from '../../../src/backbone/execute/leanSchedule.js';
import { copyReuseSelection } from '../../../src/backbone/execute/reuseSelection.js';
import { copySharedEntityResult } from '../../../src/backbone/execute/sharedResults.js';

describe('reuse copies own response keys', () => {
  it('copies a __proto__ field without changing the prototype', () => {
    const nested = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(nested, 'polluted', { value: true, enumerable: true });
    const cached = Object.create(null) as Record<string, any>;
    Object.defineProperty(cached, '__proto__', {
      value: nested,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const parent: Record<string, any> = {};
    copyReuseSelection(parent, cached, {
      leafOnly: false,
      topKeys: [],
      hasArguments: false,
      copyNested: true,
      nodes: [{ kind: 'field', key: '__proto__', args: false, children: [{ kind: 'typename' }] }],
    });
    expect(Object.getPrototypeOf(parent)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(parent, '__proto__')).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parent['__proto__'], 'polluted')).toBe(true);
  });

  it('copies a __proto__ leaf as an ordinary own property', () => {
    const cached = JSON.parse('{"__proto__": {"polluted": true}, "name": "a"}');
    const parent: Record<string, any> = {};
    copyReuseSelection(parent, cached, {
      leafOnly: true,
      topKeys: ['__proto__', 'name'],
      hasArguments: false,
      nodes: [],
    });
    expect(Object.getPrototypeOf(parent)).toBe(Object.prototype);
    expect(Object.keys(parent)).toEqual(['__proto__', 'name']);
    expect(Object.getOwnPropertyDescriptor(parent, 'name')).toEqual({
      value: 'a',
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(parent.polluted).toBeUndefined();
  });

  it('copies scalar lists of a shared result', () => {
    const entity = { tags: ['a'], box: { tags: ['b'] } };
    const copy = copySharedEntityResult(entity);
    routerDeepMerge(copy, { tags: ['c'], box: { tags: ['d'] } });
    expect(copy).toEqual({ tags: ['c'], box: { tags: ['d'] } });
    expect(entity).toEqual({ tags: ['a'], box: { tags: ['b'] } });
  });
});
