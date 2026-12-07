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
