import { gateway, type Target } from './gateway.js';

describe('requirements of interface fields that share response names', () => {
  const ranked: Target = { field: 'title', needs: 'needed: rank', reads: 'needed' };

  it('adds an aliased requirement when the client selects the same field', async () => {
    const run = gateway({ targets: [ranked] });
    const { result } = await run('{ me { item { rank title } } }');
    expect(result).toEqual({ data: { me: { item: { rank: 7, title: 'title b1 7' } } } });
  });

  it('keeps an aliased requirement apart from a client alias with the same name', async () => {
    const run = gateway({ targets: [ranked] });
    const { result } = await run('{ me { item { needed: id title } } }');
    expect(result).toEqual({ data: { me: { item: { needed: 'b1', title: 'title b1 7' } } } });
    const below = await run('{ reviews { item { needed: id title } } }');
    expect(below.result).toEqual({
      data: {
        reviews: [
          { item: { needed: 'b1', title: 'title b1 7' } },
          { item: { needed: 't1', title: 'title t1 7' } },
        ],
      },
    });
  });

  it('keeps the condition of a key that two fields need', async () => {
    const run = gateway({ targets: [{ field: 'title' }, { field: 'label' }] });
    const { result, requests } = await run(
      'query ($a: Boolean!) { me { item { title @include(if: $a) label @include(if: $a) } } }',
      { a: false },
    );
    expect(result).toEqual({ data: { me: { item: {} } } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatch(/@include\(if: \$a\) \{ id \}/);
  });

  const scored = (field: string, currency: number): Target => ({
    field,
    needs: `maker { score(currency: ${currency}) }`,
    reads: 'maker.score',
  });

  it('keeps a requirement apart from a client selection with other nested arguments', async () => {
    const run = gateway({ targets: [scored('title', 1)] });
    const { result } = await run(
      '{ me { item { ... on Book { maker { score(currency: 3) } } title } } }',
    );
    expect(result).toEqual({
      data: { me: { item: { maker: { score: 3 }, title: 'title b1 1' } } },
    });
  });

  it.each([
    'title label',
    'title label @include(if: $a)',
    'title @include(if: $a) label @include(if: $a)',
  ])('keeps two requirements with other nested arguments apart: %s', async selection => {
    const run = gateway({ targets: [scored('title', 1), scored('label', 2)] });
    const variables = selection.includes('$a') ? 'query ($a: Boolean = true)' : '';
    const { result } = await run(`${variables} { me { item { ${selection} } } }`);
    expect(result).toEqual({
      data: { me: { item: { title: 'title b1 1', label: 'label b1 2' } } },
    });
  });

  it('gives batched merge callbacks the variant their field needs', async () => {
    const run = gateway({
      targets: [
        { field: 'title', needs: 'price(currency: 1)', batched: true },
        { field: 'label', needs: 'price(currency: 2)', batched: true },
      ],
    });
    const { result } = await run('{ reviews { item { title label } } }');
    expect(result).toEqual({
      data: {
        reviews: [
          { item: { title: 'title b1 1', label: 'label b1 2' } },
          { item: { title: 'title t1 1', label: 'label t1 2' } },
        ],
      },
    });
    const nested = await run('{ me { item { title label } } }');
    expect(nested.result).toEqual({
      data: { me: { item: { title: 'title b1 1', label: 'label b1 2' } } },
    });
  });

  it('isolates a requirement that conflicts with a field on another concrete type', async () => {
    const run = gateway({ targets: [ranked] });
    const { result } = await run('{ me { item { ... on Book { needed: id } title } } }');
    expect(result).toEqual({ data: { me: { item: { needed: 'b1', title: 'title b1 7' } } } });
    const below = await run('{ reviews { item { ... on Book { needed: id } title } } }');
    expect(below.result).toEqual({
      data: {
        reviews: [
          { item: { needed: 'b1', title: 'title b1 7' } },
          { item: { title: 'title t1 7' } },
        ],
      },
    });
  });

  it('merges only requirements that are compatible with each other', async () => {
    const run = gateway({
      targets: [
        { field: 'title', needs: 'maker { name }', reads: 'maker.name' },
        { field: 'label', needs: 'maker { score(currency: 1) }', reads: 'maker.score' },
        { field: 'note', needs: 'maker { score(currency: 2) }', reads: 'maker.score' },
      ],
    });
    const maker = 'maker { name: score(currency: 3) }';
    const { result } = await run(
      `{ me { item { ... on Book { ${maker} } ... on Toy { ${maker} } title label note } } }`,
    );
    expect(result).toEqual({
      data: {
        me: {
          item: {
            maker: { name: 3 },
            title: 'title b1 null',
            label: 'label b1 1',
            note: 'note b1 2',
          },
        },
      },
    });
  });

  it.each([false, true])(
    'still reads the requirement when the client also selected that variant (batched: %s)',
    async batched => {
      const run = gateway({
        targets: [{ field: 'title', needs: 'price(currency: 1)', reads: 'price', batched }],
      });
      const { result } = await run(
        '{ me { item { ... on Book { price(currency: 3) copy: price(currency: 1) } title } } }',
      );
      expect(result).toEqual({
        data: { me: { item: { price: 3, copy: 1, title: 'title b1 1' } } },
      });
    },
  );

  it.each([false, true])(
    'reads the requirement alias of the path that produced it (batched: %s)',
    async batched => {
      const run = gateway({
        targets: [{ field: 'title', needs: 'price(currency: 1)', reads: 'price', batched }],
      });
      const both = await run(
        '{ me { a: item { ... on Book { price(currency: 3) } title } b: item { ... on Book { __mesh_rss_price: price(currency: 4) } title } } }',
      );
      expect(both.result).toEqual({
        data: {
          me: {
            a: { price: 3, title: 'title b1 1' },
            b: { __mesh_rss_price: 4, title: 'title b1 1' },
          },
        },
      });
      const colliding = await run(
        '{ me { a: item { ... on Book { price(currency: 3) } title } b: item { ... on Book { __mesh_rss_price: id } title } } }',
      );
      expect(colliding.result).toEqual({
        data: {
          me: {
            a: { price: 3, title: 'title b1 1' },
            b: { __mesh_rss_price: 'b1', title: 'title b1 1' },
          },
        },
      });
    },
  );

  describe.each([false, true])('below a fragment on an ancestor (batched: %s)', batched => {
    const run = gateway({
      targets: [{ field: 'title', needs: 'price(currency: 1)', batched, author: true }],
    });
    const book = '... on Book { author { price(currency: 3) title } }';

    it('reads the isolated requirement of the nested entity', async () => {
      const { result } = await run(`{ user(id: "u1") { item { ${book} } } }`);
      expect(result).toEqual({
        data: { user: { item: { author: { price: 3, title: 'title a-b1 1' } } } },
      });
      const below = await run(`{ reviews { item { ${book} } } }`);
      expect(below.result).toEqual({
        data: {
          reviews: [{ item: { author: { price: 3, title: 'title a-b1 1' } } }, { item: {} }],
        },
      });
    });

    it('reads the alias that each ancestor type uses', async () => {
      const toy = '... on Toy { author { __mesh_rss_price: price(currency: 4) title } }';
      const { result } = await run(`{ reviews { item { ${book} ${toy} } } }`);
      expect(result).toEqual({
        data: {
          reviews: [
            { item: { author: { price: 3, title: 'title a-b1 1' } } },
            { item: { author: { __mesh_rss_price: 4, title: 'title a-t1 1' } } },
          ],
        },
      });
    });

    it('leaves the requirement alone where the ancestor type did not isolate it', async () => {
      const { result } = await run(`{
        reviews { item { ...ToyFields ${book} } }
      } fragment ToyFields on Toy { author { price(currency: 1) title } }`);
      expect(result).toEqual({
        data: {
          reviews: [
            { item: { author: { price: 3, title: 'title a-b1 1' } } },
            { item: { author: { price: 1, title: 'title a-t1 1' } } },
          ],
        },
      });
    });

    it('tells ancestor types apart when the client aliases __typename', async () => {
      const toy = '... on Toy { author { __mesh_rss_price: price(currency: 4) title } }';
      const { result } = await run(`{ reviews { item { __typename: id ${book} ${toy} } } }`);
      expect(result).toEqual({
        data: {
          reviews: [
            { item: { __typename: 'b1', author: { price: 3, title: 'title a-b1 1' } } },
            {
              item: { __typename: 't1', author: { __mesh_rss_price: 4, title: 'title a-t1 1' } },
            },
          ],
        },
      });
    });
  });
});
