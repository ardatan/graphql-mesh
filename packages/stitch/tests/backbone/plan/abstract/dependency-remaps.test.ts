import {
  decideRemaps,
  sortedSuppliers,
  type Occurrence,
} from '../../../../src/backbone/plan/selection/dependencyRemaps/decide.js';
import { gateway } from './gateway.js';

describe('requirement remaps', () => {
  describe.each([false, true])('next to a conditional selection (batched: %s)', batched => {
    const run = gateway({ targets: [{ field: 'title', needs: 'price(currency: 1)', batched }] });
    const query = (book: string, title = 'title') =>
      `query ($include: Boolean!) { reviews { item { ${book} ... on Toy { price(currency: 3) } ${title} } } }`;

    it.each([
      ['... on Book { price(currency: 1) @include(if: $include) }', false],
      ['... on Book @include(if: $include) { price(currency: 1) }', false],
      ['... on Book { price(currency: 1) @skip(if: $include) }', true],
    ])('reads the requirement that is always fetched: %s', async (book, include) => {
      const { result } = await run(query(book), { include });
      expect(result).toEqual({
        data: {
          reviews: [{ item: { title: 'title b1 1' } }, { item: { price: 3, title: 'title t1 1' } }],
        },
      });
    });

    it('reads a requirement that shares the condition of its field', async () => {
      const { result } = await run(
        query('... on Book { price(currency: 3) }', 'title @include(if: $include)'),
        { include: true },
      );
      expect(result).toEqual({
        data: {
          reviews: [
            { item: { price: 3, title: 'title b1 1' } },
            { item: { price: 3, title: 'title t1 1' } },
          ],
        },
      });
    });

    it('skips a selection whose needed child is conditional', async () => {
      const nested = gateway({
        targets: [
          { field: 'title', needs: 'maker { score(currency: 1) }', reads: 'maker.score', batched },
        ],
      });
      const { result } = await nested(
        `query ($include: Boolean!) { reviews { item {
          ... on Book { maker { score(currency: 1) @include(if: $include) } }
          ... on Toy { maker { score(currency: 3) } }
          title
        } } }`,
        { include: false },
      );
      expect(result).toEqual({
        data: {
          reviews: [
            { item: { maker: {}, title: 'title b1 1' } },
            { item: { maker: { score: 3 }, title: 'title t1 1' } },
          ],
        },
      });
    });
  });

  describe('along many depths', () => {
    const both = new Set(['A', 'B']);
    const occurrence = (id: number, name: string, depths: number[]): Occurrence => ({
      id,
      name,
      scope: new Map(depths.map(depth => [depth, new Set(['A'])])),
      gate: undefined,
    });
    const depths = Array.from({ length: 40 }, (_, i) => i + 1);

    it('adds no entries for depths that do not change the remap', () => {
      const suppliers = [
        occurrence(0, '__mesh_rss_price', []),
        ...depths.map(depth => occurrence(depth, '__mesh_rss_price', [depth])),
      ];
      const selected = depths.map(depth => occurrence(100 + depth, 'title', [depth]));
      const entries = decideRemaps(
        [
          {
            index: 0,
            selected: [occurrence(99, 'title', []), ...selected],
            gate: undefined,
            deps: [{ expected: 'price', suppliers: sortedSuppliers(suppliers, 'price') }],
          },
        ],
        () => both,
        depths.length,
      );
      expect(entries).toEqual([{ types: new Map(), remaps: { price: '__mesh_rss_price' } }]);
    });

    it('merges depths whose types lead to the same remap', () => {
      const suppliers = depths.flatMap(depth =>
        [...both].map((type, i) => ({
          id: depth * 2 + i,
          name: '__mesh_rss_price',
          scope: new Map([[depth, new Set([type])]]),
          gate: undefined,
        })),
      );
      const entries = decideRemaps(
        [{ index: 0, gate: undefined, deps: [{ expected: 'price', suppliers }] }],
        () => both,
        depths.length,
      );
      expect(entries).toEqual([{ types: new Map(), remaps: { price: '__mesh_rss_price' } }]);
    });

    it('keeps only the depth that changes the remap', () => {
      const suppliers = [
        occurrence(0, 'price', [3]),
        occurrence(1, '__mesh_rss_price', []),
        ...depths.map(depth => occurrence(depth + 1, 'copy', [depth])),
      ];
      const entries = decideRemaps(
        [
          {
            index: 0,
            gate: undefined,
            deps: [{ expected: 'price', suppliers: sortedSuppliers(suppliers, 'price') }],
          },
        ],
        () => both,
        depths.length,
      );
      expect(entries).toEqual([
        { types: new Map([[3, new Set(['A'])]]), remaps: {} },
        { types: new Map([[3, new Set(['B'])]]), remaps: { price: '__mesh_rss_price' } },
      ]);
    });
  });
});
