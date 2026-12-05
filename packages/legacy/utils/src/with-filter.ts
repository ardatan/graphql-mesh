import { fakePromise } from '@whatwg-node/promise-helpers';

export type FilterFn<TSource = any, TArgs = any, TContext = any> = (
  rootValue?: TSource,
  args?: TArgs,
  context?: TContext,
  info?: any,
) => boolean | Promise<boolean>;
export type ResolverFn<TSource = any, TArgs = any, TContext = any> = (
  rootValue?: TSource,
  args?: TArgs,
  context?: TContext,
  info?: any,
) => AsyncIterator<any> | Promise<AsyncIterator<any>>;

export type WithFilter<TSource = any, TArgs = any, TContext = any> = (
  asyncIteratorFn: ResolverFn<TSource, TArgs, TContext>,
  filterFn: FilterFn<TSource, TArgs, TContext>,
) => ResolverFn<TSource, TArgs, TContext>;

export function withFilter<TSource = any, TArgs = any, TContext = any>(
  asyncIteratorFn: ResolverFn<TSource, TArgs, TContext>,
  filterFn: FilterFn<TSource, TArgs, TContext>,
): ResolverFn<TSource, TArgs, TContext> {
  return async (
    rootValue: TSource,
    args: TArgs,
    context: TContext,
    info: any,
  ): Promise<AsyncIterableIterator<any>> => {
    const asyncIterator = await asyncIteratorFn(rootValue, args, context, info);

    // A synchronous throw from the filter is a skipped event, like a rejection.
    const runFilter = (value: any): Promise<boolean> => {
      try {
        return fakePromise(filterFn(value, args, context, info)).catch(() => false);
      } catch {
        return fakePromise(false);
      }
    };

    const getNextPromise = () => {
      const { promise, resolve, reject } = Promise.withResolvers<IteratorResult<any>>();
      const inner = () => {
        asyncIterator
          .next()
          .then(payload => {
            if (payload.done === true) {
              resolve(payload);
              return;
            }
            runFilter(payload.value)
              .then(filterResult => {
                if (filterResult === true) {
                  resolve(payload);
                  return;
                }
                // Skip the current value and wait for the next one
                inner();
              })
              .catch(() => false); // We ignore errors from filter function;
          })
          .catch(err => {
            reject(err);
          });
      };

      inner();
      return promise;
    };

    const asyncIterator2: AsyncIterableIterator<any> = {
      next() {
        return getNextPromise();
      },
      return() {
        return asyncIterator.return();
      },
      throw(error) {
        return asyncIterator.throw(error);
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };

    return asyncIterator2;
  };
}
