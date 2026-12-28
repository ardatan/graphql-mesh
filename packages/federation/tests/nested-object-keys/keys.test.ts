import { createGateway } from '../fixtures/nested-object-keys/gateway';

interface Case {
  title: string;
  query: string;
  /** Subgraphs in the order of their requests. */
  requests: string[];
  data: object;
}

describe('Entity keys that contain an object', () => {
  let execute: Awaited<ReturnType<typeof createGateway>>;
  beforeAll(async () => {
    execute = await createGateway();
  });

  async function expectCase({ query, requests, data }: Omit<Case, 'title'>) {
    const actual = await execute(query);
    expect(actual.result).toEqual({ data });
    expect([...actual.requests].sort()).toEqual([...requests].sort());
  }

  const zones = (...ns: number[]) => ns.map(n => ({ depot: { zone: `zone${n}` } }));

  it.each<Case>([
    {
      title: 'without any key field in the query',
      query: '{ reviews { part { depot { zone } } } }',
      requests: ['social', 'catalog'],
      data: { reviews: zones(1, 2, 3).map(part => ({ part })) },
    },
    {
      title: 'with a part of the key in the query',
      query: '{ reviews { part { num depot { zone } } } }',
      requests: ['social', 'catalog'],
      data: {
        reviews: zones(1, 2, 3).map((part, i) => ({ part: { num: `num${i + 1}`, ...part } })),
      },
    },
    {
      title: 'on a root field',
      query: '{ part { depot { zone } } }',
      requests: ['social', 'catalog'],
      data: { part: { depot: { zone: 'zone1' } } },
    },
    {
      title: 'with an alias on the object',
      query: '{ reviews { part { place: depot { zone } } } }',
      requests: ['social', 'catalog'],
      data: { reviews: [1, 2, 3].map(n => ({ part: { place: { zone: `zone${n}` } } })) },
    },
    {
      title: 'in lists of entities',
      query: '{ reviews { parts { depot { zone } } } }',
      requests: ['social', 'catalog'],
      data: { reviews: [1, 2, 3].map(n => ({ parts: zones(n, n + 1) })) },
    },
    {
      title: 'with two objects in the key',
      query: '{ review { route { from { dock } to { zone } } } }',
      requests: ['social', 'catalog', 'stock'],
      data: { review: { route: { from: { dock: 40 }, to: { zone: 'zone5' } } } },
    },
    {
      title: 'with an object inside the object',
      query: '{ reviews { lot { site { zone { shade } } } } }',
      requests: ['social', 'catalog'],
      data: { reviews: [1, 2, 3].map(n => ({ lot: { site: { zone: { shade: `shade${n}` } } } })) },
    },
    {
      title: 'on two levels of the key',
      query: '{ topLot { site { floor zone { color } } } }',
      requests: ['catalog', 'social'],
      data: { topLot: { site: { floor: 50, zone: { color: 'color5' } } } },
    },
    {
      title: 'with several keys on the type',
      query: '{ review { shop { addr { town } } } }',
      requests: ['social', 'catalog'],
      data: { review: { shop: { addr: { town: 'town4' } } } },
    },
    {
      title: 'with several keys and the fields in two subgraphs',
      query: '{ review { shop { addr { lat town } } } }',
      requests: ['social', 'catalog', 'stock'],
      data: { review: { shop: { addr: { lat: 40, town: 'town4' } } } },
    },
    {
      title: 'with the fields of one object in two subgraphs',
      query: '{ part { depot { dock zone } } }',
      requests: ['social', 'catalog', 'stock'],
      data: { part: { depot: { dock: 10, zone: 'zone1' } } },
    },
  ])('loads fields of the object $title', expectCase);

  it.each<Case>([
    {
      title: 'by its own key',
      query: '{ part { depot { boss { name } } } }',
      requests: ['social', 'catalog', 'accounts'],
      data: { part: { depot: { boss: { name: 'name1' } } } },
    },
    {
      title: 'when one request loads fields of it and of the object',
      query: '{ part { depot { boss { bio } dock } } }',
      requests: ['social', 'catalog', 'stock', 'social'],
      data: { part: { depot: { boss: { bio: 'bio1' }, dock: 10 } } },
    },
    {
      title: 'and an entity below it',
      query: '{ part { depot { boss { part { cost } } } } }',
      requests: ['social', 'catalog', 'social', 'catalog'],
      data: { part: { depot: { boss: { part: { cost: 'cost2' } } } } },
    },
    {
      title: 'when another subgraph returns only the rest of the object',
      query: '{ part { depot { dock boss { part { label } } } qty } }',
      requests: ['social', 'catalog', 'stock', 'social'],
      data: { part: { depot: { dock: 10, boss: { part: { label: 'label2' } } }, qty: 10 } },
    },
    {
      title: 'when the object is a key field itself',
      query: '{ topLot { area } me { slot { shelf { load } } } }',
      requests: ['catalog', 'accounts', 'social', 'stock'],
      data: { topLot: { area: 50 }, me: { slot: { shelf: { load: 30 } } } },
    },
    {
      title: 'when the object is selected twice',
      query: '{ part { twin { depot { boss { id } } } twin { depot { dock } } } }',
      requests: ['social', 'catalog', 'stock'],
      data: { part: { twin: { depot: { boss: { id: 'id2' }, dock: 20 } } } },
    },
  ])('loads an entity below the object $title', expectCase);

  it.each<Case>([
    {
      title: 'an interface on a root field',
      query: '{ things { depot { zone } } }',
      requests: ['social', 'catalog'],
      data: { things: zones(1, 2, 3) },
    },
    {
      title: 'an interface in a value',
      query: '{ reviews { thing { depot { zone } } } }',
      requests: ['social', 'catalog'],
      data: { reviews: zones(1, 2, 3).map(thing => ({ thing })) },
    },
    {
      title: 'an interface below an entity',
      query: '{ me { reviews { things { depot { zone } } } } }',
      requests: ['accounts', 'social', 'catalog'],
      data: { me: { reviews: [{ things: zones(2, 3) }, { things: zones(3, 4) }] } },
    },
    {
      title: 'an entity below an interface',
      query: '{ me { thing { depot { boss { bio } } } } }',
      requests: ['accounts', 'social', 'catalog', 'social'],
      data: { me: { thing: { depot: { boss: { bio: 'bio1' } } } } },
    },
    {
      title: 'an entity below a fragment on one type',
      query:
        '{ me { reviews { thing { ... on Tool { depot { boss { ... on User { id } name } } } } } } }',
      requests: ['accounts', 'social', 'catalog', 'accounts'],
      data: {
        me: {
          reviews: [{ thing: { depot: { boss: { id: 'id2', name: 'name2' } } } }, { thing: {} }],
        },
      },
    },
    {
      title: 'a union with different fields per type',
      query: '{ hits { ... on Part { depot { zone } } ... on Tool { depot { dock } } } }',
      requests: ['social', 'catalog', 'stock'],
      data: { hits: [{ depot: { zone: 'zone1' } }, {}, { depot: { dock: 30 } }] },
    },
    {
      title: 'a union in a value',
      query: '{ review { hits { ... on Lot { site { owner } } } } }',
      requests: ['social', 'catalog'],
      data: { review: { hits: [{}, { site: { owner: 'owner5' } }, {}] } },
    },
  ])('loads fields of the object for $title', expectCase);

  it.each<Case>([
    {
      title: 'on the entity',
      query: '{ parts { ...P } } fragment P on Part { depot { zone } }',
      requests: ['social', 'catalog'],
      data: { parts: zones(1, 2, 5) },
    },
    {
      title: 'above the entity in a shared request',
      query: '{ me { box { ...B } favs { label } } } fragment B on Box { part { depot { dock } } }',
      requests: ['accounts', 'social', 'catalog', 'social', 'stock'],
      data: {
        me: {
          box: { part: { depot: { dock: 30 } } },
          favs: [{ label: 'label3' }, { label: 'label5' }],
        },
      },
    },
    {
      title: 'on a nested entity in a shared request',
      query:
        '{ part { ...P } things { depot { zone } } } fragment P on Part { twin { depot { city } } }',
      requests: ['social', 'catalog', 'social'],
      data: { part: { twin: { depot: { city: 'city2' } } }, things: zones(1, 2, 3) },
    },
    {
      title: 'as an inline fragment',
      query: '{ me { box { part { ... on Part { name } } } } }',
      requests: ['accounts', 'social', 'catalog'],
      data: { me: { box: { part: { name: 'name3' } } } },
    },
  ])('loads fields through a fragment $title', expectCase);

  it.each<Case>([
    {
      title: 'below another entity',
      query: '{ me { lot { tax } } }',
      requests: ['accounts', 'social', 'stock'],
      data: { me: { lot: { tax: 'tax2' } } },
    },
    {
      title: 'next to an aliased __typename',
      query: '{ users { lot { type: __typename tax } } }',
      requests: ['accounts', 'social', 'stock'],
      data: {
        users: [{ lot: { type: 'Lot', tax: 'tax2' } }, { lot: { type: 'Lot', tax: 'tax3' } }],
      },
    },
    {
      title: 'next to other fields of the key object',
      query: '{ reviews { lot { tax site { zone { shade } } } } }',
      requests: ['social', 'stock', 'catalog'],
      data: {
        reviews: [1, 2, 3].map(n => ({
          lot: { tax: `tax${n}`, site: { zone: { shade: `shade${n}` } } },
        })),
      },
    },
  ])('loads a field that requires another field of the key object $title', expectCase);

  it('keeps an alias that means another field at another path', () =>
    expectCase({
      query: '{ part { x: qty } topPart { twin { qty x: cost } } }',
      requests: ['social', 'catalog', 'stock', 'stock'],
      data: { part: { x: 10 }, topPart: { twin: { qty: 70, x: 'cost7' } } },
    }));

  it('sends a valid request for an object that is selected twice', () =>
    expectCase({
      query:
        '{ users { hits { ... on Tool { brand } } fav { lot { site { floor } site { floor } } } } }',
      requests: ['accounts', 'social', 'catalog', 'catalog', 'social'],
      data: {
        users: [
          { hits: [{}, {}, { brand: 'brand4' }], fav: { lot: { site: { floor: 50 } } } },
          { hits: [{}, {}, { brand: 'brand5' }], fav: { lot: { site: { floor: 60 } } } },
        ],
      },
    }));
});
