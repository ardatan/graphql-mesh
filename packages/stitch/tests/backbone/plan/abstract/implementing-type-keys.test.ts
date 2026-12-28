import { RenameInterfaceFields, RenameObjectFields, RenameTypes } from '@graphql-tools/wrap';
import { gateway, type Target } from './gateway.js';

describe('keys and requirements of interface fields that another subschema has', () => {
  const renameKey = (typeName: string, fieldName: string) =>
    fieldName === 'uid' ? 'id' : fieldName;

  it.each([
    {
      name: 'a renamed key',
      options: {
        key: 'uid',
        transforms: [new RenameObjectFields(renameKey), new RenameInterfaceFields(renameKey)],
      },
    },
    {
      name: 'renamed types',
      options: {
        prefix: 'Source',
        transforms: [new RenameTypes(name => name.replace(/^Source/, ''))],
      },
    },
  ])('resolves with $name', async ({ options }) => {
    const run = gateway(options);
    expect((await run('{ reviews { item { title } } }')).result).toEqual({
      data: { reviews: [{ item: { title: 'title b1' } }, { item: { title: 'title t1' } }] },
    });
    expect((await run('{ me { item { title } } }')).result).toEqual({
      data: { me: { item: { title: 'title b1' } } },
    });
  });

  const twoPrices: Target[] = [
    { field: 'title', needs: 'price(currency: 1)' },
    { field: 'label', needs: 'price(currency: 2)' },
  ];

  it.each([
    { a: true, b: true },
    { a: true, b: false },
    { a: false, b: true },
  ])(
    'keeps two argument variants of one requirement apart with a: $a and b: $b',
    async ({ a, b }) => {
      const run = gateway({ targets: twoPrices });
      const item = (id: string, kind: string) => ({
        kind,
        ...(a ? { title: `title ${id} 1` } : {}),
        ...(b ? { label: `label ${id} 2` } : {}),
      });
      const selection = 'kind title @include(if: $a) label @include(if: $b)';
      const below = await run(
        `query ($a: Boolean!, $b: Boolean!) { reviews { item { ${selection} } } }`,
        { a, b },
      );
      expect(below.result).toEqual({
        data: { reviews: [{ item: item('b1', 'book') }, { item: item('t1', 'toy') }] },
      });
      expect(below.requests[0]).toContain('__mesh_rss_price: price(currency: 2)');

      const nested = await run(
        `query ($a: Boolean!, $b: Boolean!) { me { item { ${selection} } } }`,
        {
          a,
          b,
        },
      );
      expect(nested.result).toEqual({ data: { me: { item: item('b1', 'book') } } });
      expect(nested.requests[0]).toContain('__mesh_rss_price: price(currency: 2)');
    },
  );

  it('uses one alias for a variant that two fields need', async () => {
    const run = gateway({
      targets: [...twoPrices, { field: 'note', needs: 'price(currency: 2)' }],
    });
    const { result, requests } = await run(`query ($a: Boolean = true, $b: Boolean = true) {
      me { item { title label @include(if: $a) note @include(if: $b) } }
    }`);
    expect(result).toEqual({
      data: { me: { item: { title: 'title b1 1', label: 'label b1 2', note: 'note b1 2' } } },
    });
    expect(requests[0]!.match(/__mesh_rss_price: price\(currency: 2\)/g)).toHaveLength(4);
    expect(requests[0]).not.toContain('__mesh_rss_price_');
  });

  it.each(['... on Book { price(currency: 3) }', 'price: id'])(
    'keeps the alias of a requirement next to %s',
    async selection => {
      const run = gateway({
        targets: [{ field: 'title', needs: 'needed: price(currency: 1)', reads: 'needed' }],
      });
      const { result, requests } = await run(`{ me { item { ${selection} title } } }`);
      expect(result.errors).toBeUndefined();
      expect(result.data).toMatchObject({ me: { item: { title: 'title b1 1' } } });
      expect(requests[0]).toContain('needed: price(currency: 1)');
    },
  );
});
