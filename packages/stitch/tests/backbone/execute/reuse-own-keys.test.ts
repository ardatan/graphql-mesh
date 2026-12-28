import { copyReuseSelection } from '../../../src/backbone/execute/reuseSelection.js';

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
});
