import { createGateway } from '../fixtures/nested-object-keys/gateway';

interface Case {
  title: string;
  query: string;
  included: { requests: string[]; data: object };
  skipped: { requests: string[]; data: object };
}

describe('@skip and @include below an entity key that contains an object', () => {
  let execute: Awaited<ReturnType<typeof createGateway>>;
  beforeAll(async () => {
    execute = await createGateway();
  });

  const cases: Case[] = [
    {
      title: 'on a field of the object',
      query: 'query ($on: Boolean!) { part { depot { zone @include(if: $on) } } }',
      included: {
        requests: ['social', 'catalog'],
        data: { part: { depot: { zone: 'zone1' } } },
      },
      skipped: { requests: ['social'], data: { part: { depot: {} } } },
    },
    {
      title: 'on one of two selections of the object',
      query: 'query ($on: Boolean!) { part { depot @include(if: $on) { zone } depot { dock } } }',
      included: {
        requests: ['social', 'catalog', 'stock'],
        data: { part: { depot: { zone: 'zone1', dock: 10 } } },
      },
      skipped: { requests: ['social', 'stock'], data: { part: { depot: { dock: 10 } } } },
    },
    {
      title: 'on one of two selections of an entity in another subgraph',
      query:
        'query ($on: Boolean!) { part { twin @include(if: $on) { depot { boss { id } } } twin { depot { dock } } } }',
      included: {
        requests: ['social', 'catalog', 'stock'],
        data: { part: { twin: { depot: { boss: { id: 'id2' }, dock: 20 } } } },
      },
      skipped: {
        requests: ['social', 'catalog', 'stock'],
        data: { part: { twin: { depot: { dock: 20 } } } },
      },
    },
    {
      title: 'on an entity whose key is then incomplete',
      query:
        'query ($on: Boolean!) { topPart { label twin { name } twin @include(if: $on) { depot { city } lot { tax } } } }',
      included: {
        requests: ['catalog', 'social', 'stock'],
        data: {
          topPart: {
            label: 'label6',
            twin: { name: 'name7', depot: { city: 'city7' }, lot: { tax: 'tax9' } },
          },
        },
      },
      skipped: {
        requests: ['catalog', 'social'],
        data: { topPart: { label: 'label6', twin: { name: 'name7' } } },
      },
    },
    {
      title: 'on a field next to the object, in one request',
      query:
        'query ($on: Boolean!) { hits { ... on Lot { site { zone { shade } } price @include(if: $on) } } }',
      included: {
        requests: ['social', 'catalog'],
        data: { hits: [{}, { site: { zone: { shade: 'shade2' } }, price: 20 }, {}] },
      },
      skipped: {
        requests: ['social', 'catalog'],
        data: { hits: [{}, { site: { zone: { shade: 'shade2' } } }, {}] },
      },
    },
    {
      title: 'on a field of the object, in one request with another field',
      query:
        'query ($on: Boolean!) { hits { ... on Lot { price } ... on Lot { site { owner @include(if: $on) } } } }',
      included: {
        requests: ['social', 'catalog'],
        data: { hits: [{}, { price: 20, site: { owner: 'owner2' } }, {}] },
      },
      skipped: {
        requests: ['social', 'catalog'],
        data: { hits: [{}, { price: 20, site: {} }, {}] },
      },
    },
  ];

  it.each(
    cases.flatMap(({ title, query, included, skipped }) => [
      { title, query, state: 'included', on: true, ...included },
      { title, query, state: 'skipped', on: false, ...skipped },
    ]),
  )('works $title when $state', async ({ query, on, requests, data }) => {
    const actual = await execute(query, { on });
    expect(actual.result).toEqual({ data });
    expect([...actual.requests].sort()).toEqual([...requests].sort());
  });
});
