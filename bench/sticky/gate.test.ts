import {
  aggregateStickyRatios,
  coefficientOfVariation,
  compareStickySnapshots,
  hopsExceedQp,
  hopsRegressed,
  median,
  ratioRegressed,
  rowsFromResultsJson,
  snapshotFromResults,
  stickyRatiosFromRows,
  type BenchRow,
  type StickySnapshot,
} from './gate';

function row(name: string, hz: number, rme = 1): BenchRow {
  return { suite: 'federation/federation', name, hz, rme, complete: true };
}

describe('bench sticky gate', () => {
  describe('median / variance helpers', () => {
    it('medians odd and even samples', () => {
      expect(median([3, 1, 2])).toBe(2);
      expect(median([4, 1, 2, 3])).toBe(2.5);
    });

    it('reports coefficient of variation without inventing a tolerance', () => {
      const samples = [1.0, 1.1, 0.9];
      const cv = coefficientOfVariation(samples);
      expect(cv).toBeGreaterThan(0);
      expect(cv).toBeLessThan(0.2);
    });
  });

  describe('stickyRatiosFromRows', () => {
    it('builds same-run ratios for the sticky cells', () => {
      const ratios = stickyRatiosFromRows([
        row('Stitching', 200),
        row('Apollo Gateway', 100),
        row('Stitching (backbone)', 150),
        row('Router QP', 100),
        row('Hive GW w/ Stitching', 80),
        row('Hive GW w/ Router QP', 40),
      ]);
      expect(ratios).toEqual(
        expect.arrayContaining([
          { key: 'Stitching / Apollo (node)', value: 2 },
          { key: 'Stitching (backbone) / Router QP (node)', value: 1.5 },
          { key: 'Hive GW w/ Stitching / Hive GW w/ Router QP (node)', value: 2 },
        ]),
      );
    });

    it('matches pre-rename Hive Gateway aliases', () => {
      const ratios = stickyRatiosFromRows([
        row('Hive Gateway w/ Tools', 90),
        row('Hive Gateway w/ Hive Router Query Planner', 45),
      ]);
      expect(ratios).toEqual([
        { key: 'Hive GW w/ Stitching / Hive GW w/ Router QP (node)', value: 2 },
      ]);
    });
  });

  describe('aggregateStickyRatios', () => {
    it('uses median across repeats and reports variance', () => {
      const a = stickyRatiosFromRows([row('Stitching', 200), row('Apollo Gateway', 100)]);
      expect(a[0]!.value).toBe(2);
      const { ratios, variance } = aggregateStickyRatios([
        [row('Stitching', 180), row('Apollo Gateway', 100)],
        [row('Stitching', 200), row('Apollo Gateway', 100)],
        [row('Stitching', 220), row('Apollo Gateway', 100)],
      ]);
      expect(ratios).toEqual([{ key: 'Stitching / Apollo (node)', value: 2 }]);
      expect(variance[0]).toMatchObject({
        key: 'Stitching / Apollo (node)',
        median: 2,
        min: 1.8,
        max: 2.2,
        samples: 3,
      });
      expect(variance[0]!.cv).toBeGreaterThan(0);
    });
  });

  describe('regression predicates', () => {
    it('treats any ratio drop as a regression (no 10% cushion)', () => {
      expect(ratioRegressed(0.99, 1.0)).toBe(true);
      expect(ratioRegressed(1.0, 1.0)).toBe(false);
      expect(ratioRegressed(1.01, 1.0)).toBe(false);
    });

    it('treats any hop increase as a regression and enforces mesh <= qp', () => {
      expect(hopsRegressed(54, 53)).toBe(true);
      expect(hopsRegressed(53, 53)).toBe(false);
      expect(hopsExceedQp(54, 53)).toBe(true);
      expect(hopsExceedQp(53, 53)).toBe(false);
    });
  });

  describe('compareStickySnapshots', () => {
    const hops = (mesh: number, qp = 53): StickySnapshot['hops'] => ({
      queries: { product_page: { backbone: mesh, hiveRouterRustQp: qp } },
      maxRatio: mesh / qp,
    });

    const snap = (ratio: number, mesh: number): StickySnapshot => ({
      ratios: [{ key: 'Stitching / Apollo (node)', value: ratio }],
      hops: hops(mesh),
    });

    const refs = {
      baseBranch: 'master',
      baseRequested: 'master',
      baseFallback: false,
      previousCommitSha: 'abcdef0123456789',
      firstCommit: false,
    };

    it('fails when behind base or previous commit on ratios or hops', () => {
      const result = compareStickySnapshots(
        snap(1.9, 54),
        { base: snap(2.0, 53), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(
        result.regressions.some(r => r.includes('Stitching / Apollo') && r.includes('master')),
      ).toBe(true);
      expect(result.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(true);
      expect(
        result.regressions.some(r => r.includes('product_page') && r.includes('Hive Router QP')),
      ).toBe(true);
      expect(result.sections.vsPrevious).toContain('commit `abcdef0`');
      expect(result.sections.vsPrevious).not.toMatch(/\btip\b/i);
    });

    it('passes when equal or better than both peers and qp', () => {
      const result = compareStickySnapshots(
        snap(2.1, 52),
        { base: snap(2.0, 53), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(result.regressions).toEqual([]);
    });

    it('skips previous-commit gate on the first Bench of a PR', () => {
      const result = compareStickySnapshots(
        snap(1.5, 53),
        { base: snap(2.0, 53), previous: null },
        { ...refs, previousCommitSha: null, firstCommit: true },
        '| table |\n',
      );
      expect(result.regressions.some(r => r.includes('commit'))).toBe(false);
      expect(result.sections.vsPrevious).toContain('First successful Bench');
      // Still gated vs base
      expect(result.regressions.some(r => r.includes('master'))).toBe(true);
    });

    it('notes master fallback in sticky prose', () => {
      const result = compareStickySnapshots(
        snap(2.0, 53),
        { base: snap(2.0, 53), previous: null },
        {
          baseBranch: 'master',
          baseRequested: 'ardatan/parent-pr',
          baseFallback: true,
          previousCommitSha: null,
          firstCommit: true,
        },
        '| table |\n',
      );
      expect(result.sections.notes).toContain('fell back to `master`');
      expect(result.sections.notes).toContain('ardatan/parent-pr');
    });
  });

  describe('rowsFromResultsJson', () => {
    it('parses Vitest 5 json reporter shape', () => {
      const rows = rowsFromResultsJson({
        testResults: [
          {
            name: '/repo/bench/federation/federation.bench.ts',
            assertionResults: [
              {
                benchmarks: [
                  {
                    tasks: [
                      {
                        name: 'Stitching',
                        throughput: { mean: 123.4, rme: 2.5 },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });
      expect(rows).toEqual([
        {
          suite: 'federation/federation',
          name: 'Stitching',
          hz: 123.4,
          rme: 2.5,
          complete: true,
        },
      ]);
    });
  });

  describe('snapshotFromResults', () => {
    it('aggregates multi-run results into a median snapshot', () => {
      const mk = (hz: number) => ({
        testResults: [
          {
            name: 'bench/federation/federation.bench.ts',
            assertionResults: [
              {
                benchmarks: [
                  {
                    tasks: [
                      { name: 'Stitching', throughput: { mean: hz, rme: 1 } },
                      { name: 'Apollo Gateway', throughput: { mean: 100, rme: 1 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });
      const snap = snapshotFromResults([mk(180), mk(200), mk(220)], null);
      expect(snap.ratios).toEqual([{ key: 'Stitching / Apollo (node)', value: 2 }]);
      expect(snap.ratioVariance?.[0]?.samples).toBe(3);
      expect(snap.ratioVariance?.[0]?.cv).toBeGreaterThan(0);
    });
  });
});
