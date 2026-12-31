import { entryPointAppliesToParent } from '../../src/backbone/mergeEntry.js';
import { entryPointAppliesToParent as classicEntryPointAppliesToParent } from '../../src/entryPointAppliesToParent.js';
import { aliasedKey, aliasOnlyKey, plainKey, run } from './fixture.js';

describe('aliased merge keys', () => {
  it('keeps an aliased key next to the same field without an alias', async () => {
    expect(await run(aliasedKey, '{ order { customer { id balance } } }')).toEqual({
      order: { customer: { id: 'c1', balance: 10 } },
    });
  });

  it('keeps an aliased key inside an inline fragment', async () => {
    expect(
      await run(aliasedKey, '{ order { customer { ... on Customer { id balance } } } }'),
    ).toEqual({ order: { customer: { id: 'c1', balance: 10 } } });
  });

  it('finds a key that is only selected under an alias', async () => {
    expect(await run(aliasOnlyKey, '{ order { total } }')).toEqual({ order: { total: 5 } });
    expect(await run(aliasOnlyKey, '{ order { customer { balance } } }')).toEqual({
      order: { customer: { balance: 10 } },
    });
  });

  it('does not read a client alias named like the key', async () => {
    expect(await run(plainKey, '{ order { customer { id: referrerId balance } } }')).toEqual({
      order: { customer: { id: 'c2', balance: 10 } },
    });
    expect(
      await run(plainKey, '{ order { customer { ... on Customer { id: referrerId balance } } } }'),
    ).toEqual({ order: { customer: { id: 'c2', balance: 10 } } });
  });

  it('keeps a client alias named like the key on the root object', async () => {
    expect(await run(plainKey, '{ order { id: alt total } }')).toEqual({
      order: { id: 'o2', total: 5 },
    });
    expect(await run(aliasOnlyKey, '{ order { mergeKey: alt total } }')).toEqual({
      order: { mergeKey: 'o2', total: 5 },
    });
  });

  it('keeps a client alias named like an aliased key on a nested object', async () => {
    expect(
      await run(aliasedKey, '{ order { customer { mergeKey: referrerId balance } } }'),
    ).toEqual({ order: { customer: { mergeKey: 'c2', balance: 10 } } });
  });

  it('keeps a client field named like the alias of a key', async () => {
    const config = { selectionSet: '{ referrerId: id }', key: ({ referrerId }: any) => referrerId };
    expect(await run(config, '{ order { customer { referrerId balance } } }')).toEqual({
      order: { customer: { referrerId: 'c2', balance: 10 } },
    });
    expect(await run(config, '{ order { customer { balance referrerId } } }')).toEqual({
      order: { customer: { balance: 10, referrerId: 'c2' } },
    });
  });

  it('reuses a client field that matches the aliased key', async () => {
    expect(
      await run(aliasOnlyKey, '{ order { mergeKey: id customer { mergeKey: id balance } } }'),
    ).toEqual({ order: { mergeKey: 'o1', customer: { mergeKey: 'c1', balance: 10 } } });
  });

  it('checks entry points by the response name of the key', () => {
    const entry = { selectionSet: '{ mergeKey: id }' };
    expect(entryPointAppliesToParent(entry, { mergeKey: 'o1' })).toBe(true);
    expect(entryPointAppliesToParent(entry, { id: 'o1' })).toBe(false);
    expect(classicEntryPointAppliesToParent(entry, { mergeKey: 'o1' })).toBe(true);
    expect(classicEntryPointAppliesToParent(entry, { id: 'o1' })).toBe(false);
  });
});
