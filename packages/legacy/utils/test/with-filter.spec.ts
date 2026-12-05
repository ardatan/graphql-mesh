import { withFilter } from '../src/with-filter.js';

function isEven(x: number) {
  if (x === undefined) {
    throw Error('Undefined value passed to filterFn');
  }
  return x % 2 === 0;
}

const testFiniteAsyncIterator: AsyncIterableIterator<number> = (async function* () {
  for (const value of [1, 2, 3, 4, 5, 6, 7, 8]) {
    yield value;
  }
})();

describe('withFilter', () => {
  it('works properly with finite asyncIterators', async () => {
    const filteredAsyncIterator = await withFilter(() => testFiniteAsyncIterator, isEven)();

    for (let i = 1; i <= 4; i++) {
      const result = await filteredAsyncIterator.next();
      expect(result).toBeDefined();
      expect(result.value).toEqual(i * 2);
      expect(result.done).toBe(false);
    }
    const doneResult = await filteredAsyncIterator.next();
    expect(doneResult).toBeDefined();
    expect(doneResult.value).toBeUndefined();
    expect(doneResult.done).toBe(true);
  });

  it('skips events when filterFn throws synchronously, like a rejected promise', async () => {
    const throwOnThree = (x: number) => {
      if (x === 3) {
        throw new Error('sync filter failure');
      }
      return x % 2 === 1;
    };
    const rejectOnFive = (x: number) =>
      x === 5 ? Promise.reject(new Error('async filter failure')) : throwOnThree(x);
    for (const filterFn of [throwOnThree, rejectOnFive]) {
      const source = (async function* () {
        for (const value of [1, 2, 3, 4, 5, 7]) {
          yield value;
        }
      })();
      const iterator = await withFilter(() => source, filterFn)();
      const values: number[] = [];
      for (let result = await iterator.next(); !result.done; result = await iterator.next()) {
        values.push(result.value);
      }
      expect(values).toEqual(filterFn === throwOnThree ? [1, 5, 7] : [1, 7]);
    }
  });
});
