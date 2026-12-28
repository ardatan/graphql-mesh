import { createGateway } from '../fixtures/nested-object-keys/gateway';

interface Case {
  title: string;
  query: string;
  on?: boolean;
  requests: string[];
  data: object;
}

describe('Shared requests for entities whose key contains an object', () => {
  let execute: Awaited<ReturnType<typeof createGateway>>;
  beforeAll(async () => {
    execute = await createGateway();
  });

  const cases: Case[] = [
    {
      title: 'does not wait for another field of the object that @requires names',
      query: '{ hits { ... on Lot { tax site { owner } } ... on Tool { depot { zone dock } } } }',
      requests: ['social', 'catalog', 'stock'],
      data: {
        hits: [
          {},
          { tax: 'tax2', site: { owner: 'owner2' } },
          { depot: { zone: 'zone3', dock: 30 } },
        ],
      },
    },
    {
      title: 'joins fetches when the same alias is only used on another type',
      query: `{
        hits {
          ... on Tool {
            depot {
              boss {
                thing { ... on Tool { brand } ... on Gear { xx: serial depot { zone } } }
                hits { ... on Tool { xx: brand } }
              }
              dock
            }
            brand
          }
        }
      }`,
      requests: ['social', 'catalog', 'stock', 'social', 'catalog'],
      data: {
        hits: [
          {},
          {},
          {
            depot: {
              boss: {
                thing: { xx: 'serial3', depot: { zone: 'zone3' } },
                hits: [{}, {}, { xx: 'brand6' }],
              },
              dock: 30,
            },
            brand: 'brand3',
          },
        ],
      },
    },
    {
      title: 'keeps the same alias for different fields apart in one request',
      query: '{ me { fav { xx: label } favs { lot { area } twin { xx: depot { city } } } } }',
      requests: ['accounts', 'catalog', 'social', 'catalog'],
      data: {
        me: {
          fav: { xx: 'label3' },
          favs: [
            { lot: { area: 50 }, twin: { xx: { city: 'city4' } } },
            { lot: { area: 70 }, twin: { xx: { city: 'city6' } } },
          ],
        },
      },
    },
    {
      title: 'joins a field under @include with the same field at another path',
      query:
        'query ($on: Boolean!) { box { shop { opens @include(if: $on) } } review { shop { opens } part { name } } }',
      on: false,
      requests: ['social', 'catalog'],
      data: { box: { shop: {} }, review: { shop: { opens: 'opens4' }, part: { name: 'name4' } } },
    },
    {
      title: 'joins a field under @include in an inline fragment of the same type',
      query:
        'query ($on: Boolean!) { shop { ... on Shop { addr { ... on Addr { lat town @include(if: $on) } } } } shop { opens } }',
      on: true,
      requests: ['social', 'catalog', 'stock'],
      data: { shop: { addr: { lat: 20, town: 'town2' }, opens: 'opens2' } },
    },
    {
      title: 'joins a field under @include with another field at another path',
      query: 'query ($on: Boolean!) { xx: shop { addr { lat @include(if: $on) } } shop { staff } }',
      on: true,
      requests: ['social', 'stock'],
      data: { xx: { addr: { lat: 20 } }, shop: { staff: 20 } },
    },
    {
      title: 'joins an entity under @include with the same entity selected always',
      query: `query ($on: Boolean!) {
        hits {
          ... on Part { twin { name } yy: lot { site { floor } } }
          ... on Part {
            ... @include(if: $on) { twin { ww: label } }
            lot { area }
            depot { boss { slot { shelf { load } } } }
          }
        }
      }`,
      on: true,
      requests: ['social', 'catalog', 'social', 'stock'],
      data: {
        hits: [
          {
            twin: { name: 'name2', ww: 'label2' },
            yy: { site: { floor: 30 } },
            lot: { area: 30 },
            depot: { boss: { slot: { shelf: { load: 30 } } } },
          },
          {},
          {},
        ],
      },
    },
  ];

  it.each(cases)('$title', async ({ query, on, requests, data }) => {
    const actual = await execute(query, on == null ? undefined : { on });
    expect(actual.result).toEqual({ data });
    expect([...actual.requests].sort()).toEqual([...requests].sort());
  });
});
