import * as graphql from 'graphql';
import { useEngine } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { createQuery } from './helpers.js';

describe.each(['config', 'directive'] as const)('%s response field collection', mode => {
  it.each([
    '{ foo foo }',
    '{ foo ...F } fragment F on Query { foo }',
    '{ ...F ...F } fragment F on Query { foo }',
    '{ ... on Query { foo } ...F } fragment F on Query { foo }',
    '{ foo @skip(if: true) foo }',
    '{ ...F @skip(if: true) ...F } fragment F on Query { foo }',
  ])('charges merged selections once: %s', async query => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode });
    expect(await execute({}, {}, query)).toEqual({ data: { foo: 'bar' } });
    const limited = await execute({}, {}, query);
    expect(limited.errors).toHaveLength(1);
    expect(limited.errors?.[0]?.path).toEqual(['foo']);
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
  });

  it('keeps distinct aliases as separate quota checks', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode });
    const limited = await execute({}, {}, '{ first: foo second: foo }');
    expect(limited.errors).toHaveLength(1);
    expect(limited.errors?.[0]?.path).toEqual(['second']);
    expect(limited.data).toBeUndefined();
  });

  it('does not repeatedly expand fragments at the same response location', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode });
    const fragments = ['fragment F0 on Query { foo }'];
    for (let index = 1; index <= 40; index++) {
      fragments.push(`fragment F${index} on Query { ...F${index - 1} ...F${index - 1} }`);
    }
    const query = `{ ...F40 } ${fragments.join('\n')}`;
    expect(await execute({}, {}, query)).toEqual({ data: { foo: 'bar' } });
    expect((await execute({}, {}, query)).errors).toHaveLength(1);
  });

  it('preflights only the selected operation in a large document', async () => {
    using cache = new InMemoryLRUCache();
    let unselectedSelectionReads = 0;
    const execute = createQuery({
      cache,
      mode,
      enginePlugin: useEngine({
        ...graphql,
        parse(source, options) {
          const document = graphql.parse(source, options);
          for (const definition of document.definitions) {
            if (
              definition.kind === graphql.Kind.OPERATION_DEFINITION &&
              definition.name?.value !== 'Q0' &&
              definition.name?.value !== 'Q19999'
            ) {
              const selectionSet = definition.selectionSet;
              Object.defineProperty(definition, 'selectionSet', {
                get() {
                  unselectedSelectionReads++;
                  return selectionSet;
                },
              });
            }
          }
          return document;
        },
      }),
    });
    const query = [
      ...Array.from({ length: 20_000 }, (_, index) => `query Q${index} { ...Selected }`),
      'fragment Selected on Query { ...Nested }',
      'fragment Nested on Query { foo }',
      'query Unselected { ...Ignored }',
      `fragment Ignored on Query { ${'bar '.repeat(10_001)} }`,
    ].join('\n');

    const start = performance.now();
    expect(await execute({}, {}, query, 'Q19999')).toEqual({ data: { foo: 'bar' } });
    expect(unselectedSelectionReads).toBe(0);
    expect(performance.now() - start).toBeLessThan(5_000);

    // The helper parses a fresh document for each request.
    const retryStart = performance.now();
    const limited = await execute({}, {}, query, 'Q0');
    expect(unselectedSelectionReads).toBe(0);
    expect(performance.now() - retryStart).toBeLessThan(5_000);
    expect(limited.errors).toHaveLength(1);
    expect(limited.errors?.[0]?.path).toEqual(['foo']);
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
  }, 30_000);

  it('evaluates fragment inclusion for each request using coerced variables', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode });
    const query =
      'query ($show: Boolean = false) { ...F @include(if: $show) } fragment F on Query { foo }';
    expect(await execute({}, {}, query)).toEqual({ data: {} });
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
    expect(await execute({}, { show: true }, query)).toEqual({ data: { foo: 'bar' } });
    expect((await execute({}, { show: true }, query)).errors).toHaveLength(1);
  });

  it.each([
    '{ foo @skip(if: true) }',
    '{ ...F @include(if: false) } fragment F on Query { foo }',
    '{ ... on Query @skip(if: true) { foo } }',
  ])('does not charge excluded selections: %s', async query => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode });
    expect(await execute({}, {}, query)).toEqual({ data: {} });
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
    expect(await execute({}, {}, '{ foo }')).toEqual({ data: { foo: 'bar' } });
  });
});
