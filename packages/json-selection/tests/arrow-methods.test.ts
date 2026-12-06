import { applyArrowMethods, splitArrowMethods } from '../src/arrow-methods.js';

describe('splitArrowMethods / applyArrowMethods', () => {
  it('peels trailing ->first / ->last / ->size', () => {
    expect(splitArrowMethods('$request.headers.x->first')).toEqual({
      key: '$request.headers.x',
      arrowMethods: ['first'],
    });
    expect(splitArrowMethods('items->size->first')).toEqual({
      key: 'items',
      arrowMethods: ['size', 'first'],
    });
    expect(splitArrowMethods('items->map(@.id)')).toEqual({
      key: 'items->map(@.id)',
      arrowMethods: [],
    });
  });

  it('applies first / last / size', () => {
    expect(applyArrowMethods(['first'], [10, 20])).toBe(10);
    expect(applyArrowMethods(['last'], [10, 20])).toBe(20);
    expect(applyArrowMethods(['size'], [10, 20])).toBe(2);
    expect(applyArrowMethods(['size'], { a: 1 })).toBe(1);
    expect(applyArrowMethods(['size'], 'ab')).toBe(2);
    expect(applyArrowMethods(['first', 'size'], [[1, 2], [3]])).toBe(2);
  });
});
