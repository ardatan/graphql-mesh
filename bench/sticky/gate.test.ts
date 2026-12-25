import {
  aggregateStickyRatios,
  coefficientOfVariation,
  compareStickySnapshots,
  hopsExceedQp,
  hopsRegressed,
  median,
  PLAN_TIME_REGRESSION_CEILING,
  planTimeRegressed,
  RATIO_REGRESSION_FLOOR,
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

    it('reports coefficient of variation without inventing a hop tolerance', () => {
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

    it('matches Stitching (classic) as the Stitching / Apollo sticky cell', () => {
      const ratios = stickyRatiosFromRows([
        row('Stitching (classic)', 200),
        row('Apollo Gateway', 100),
        row('Router QP', 100),
        row('Stitching (backbone)', 95),
      ]);
      expect(ratios).toEqual(
        expect.arrayContaining([
          { key: 'Stitching / Apollo (node)', value: 2 },
          { key: 'Stitching (backbone) / Router QP (node)', value: 0.95 },
        ]),
      );
    });
  });

  describe('aggregateStickyRatios', () => {
    it('uses mean across two repeats and reports variance', () => {
      const a = stickyRatiosFromRows([row('Stitching', 200), row('Apollo Gateway', 100)]);
      expect(a[0]!.value).toBe(2);
      const { ratios, variance } = aggregateStickyRatios([
        [row('Stitching', 180), row('Apollo Gateway', 100)],
        [row('Stitching', 220), row('Apollo Gateway', 100)],
      ]);
      // Mean of 1.8 and 2.2 is 2.0 (same as median of two samples).
      expect(ratios).toEqual([{ key: 'Stitching / Apollo (node)', value: 2 }]);
      expect(variance[0]).toMatchObject({
        key: 'Stitching / Apollo (node)',
        median: 2,
        min: 1.8,
        max: 2.2,
        samples: 2,
      });
      expect(variance[0]!.cv).toBeGreaterThan(0);
    });
  });

  describe('regression predicates', () => {
    it('allows Hz ratios down to exactly 5% below peer', () => {
      expect(RATIO_REGRESSION_FLOOR).toBe(0.95);
      expect(ratioRegressed(0.95, 1.0)).toBe(false);
      expect(ratioRegressed(1.0 * RATIO_REGRESSION_FLOOR, 1.0)).toBe(false);
      expect(ratioRegressed(1.9, 2.0)).toBe(false); // exactly 5%
      expect(ratioRegressed(1.0, 1.0)).toBe(false);
      expect(ratioRegressed(1.01, 1.0)).toBe(false);
    });

    it('fails when a Hz ratio drops just beyond 5%', () => {
      const peer = 2.0;
      const floor = peer * RATIO_REGRESSION_FLOOR;
      expect(ratioRegressed(floor - Number.EPSILON, peer)).toBe(true);
      expect(ratioRegressed(0.94, 1.0)).toBe(true);
      expect(ratioRegressed(1.89, 2.0)).toBe(true);
    });

    it('treats any hop increase as a regression and enforces mesh <= qp', () => {
      expect(hopsRegressed(54, 53)).toBe(true);
      expect(hopsRegressed(53, 53)).toBe(false);
      expect(hopsExceedQp(54, 53)).toBe(true);
      expect(hopsExceedQp(53, 53)).toBe(false);
    });

    it('allows plan time up to exactly 5% above peer', () => {
      expect(PLAN_TIME_REGRESSION_CEILING).toBe(1.05);
      expect(planTimeRegressed(1.05, 1.0)).toBe(false);
      expect(planTimeRegressed(1.0 * PLAN_TIME_REGRESSION_CEILING, 1.0)).toBe(false);
      expect(planTimeRegressed(210, 200)).toBe(false);
      expect(planTimeRegressed(200, 200)).toBe(false);
      expect(planTimeRegressed(190, 200)).toBe(false);
    });

    it('fails when plan time rises just beyond 5%', () => {
      const peer = 200;
      const ceiling = peer * PLAN_TIME_REGRESSION_CEILING;
      expect(planTimeRegressed(ceiling + 1e-6, peer)).toBe(true);
      expect(planTimeRegressed(211, 200)).toBe(true);
      expect(planTimeRegressed(1.06, 1.0)).toBe(true);
    });
  });

  describe('compareStickySnapshots', () => {
    const hops = (mesh: number, qp = 53): StickySnapshot['hops'] => ({
      queries: { product_page: { backbone: mesh, hiveRouterRustQp: qp } },
      maxRatio: mesh / qp,
    });

    const planTimes = (
      meshMs: number,
      routerQpMs = 10,
    ): NonNullable<StickySnapshot['planTimes']> => ({
      runs: 2,
      queries: {
        product_page: {
          meshMs,
          routerQpMs,
          ratio: meshMs / routerQpMs,
          meshRuns: [meshMs, meshMs],
          routerQpRuns: [routerQpMs, routerQpMs],
        },
      },
    });

    const snap = (
      ratio: number,
      mesh: number,
      meshMs?: number,
      routerQpMs = 10,
    ): StickySnapshot => ({
      ratios: [{ key: 'Stitching / Apollo (node)', value: ratio }],
      hops: hops(mesh),
      planTimes: meshMs == null ? null : planTimes(meshMs, routerQpMs),
    });

    const refs = {
      baseBranch: 'master',
      baseRequested: 'master',
      baseFallback: false,
      previousCommitSha: 'abcdef0123456789',
      firstCommit: false,
    };

    it('fails when ratio is more than 5% below peers or hops regress', () => {
      // 1.89 / 2.0 = 5.5% drop -> ratio fail; hops 54 > 53 -> hop fail
      const result = compareStickySnapshots(
        snap(1.89, 54),
        { base: snap(2.0, 53), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(
        result.regressions.some(r => r.includes('Stitching / Apollo') && r.includes('master')),
      ).toBe(true);
      expect(result.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(true);
      expect(
        result.regressions.some(r => r.includes('product_page') && r.includes('Router QP')),
      ).toBe(true);
      expect(result.sections.vsPrevious).toContain('commit `abcdef0`');
      expect(result.sections.vsPrevious).not.toMatch(/\btip\b/i);
      expect(result.sections.vsBase).toContain('0.95');
    });

    it('passes ratio at exactly 5% below peer while still failing hop increases', () => {
      // 1.9 / 2.0 = exactly 5% -> ratio OK; hops still strict
      const result = compareStickySnapshots(
        snap(1.9, 54),
        { base: snap(2.0, 53), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(result.regressions.some(r => r.includes('Stitching / Apollo'))).toBe(false);
      expect(
        result.regressions.some(r => r.includes('product_page') && r.includes('Router QP')),
      ).toBe(true);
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
      // 1.5 / 2.0 = 25% drop -> still fails vs base under the 5% floor
      const result = compareStickySnapshots(
        snap(1.5, 53),
        { base: snap(2.0, 53), previous: null },
        { ...refs, previousCommitSha: null, firstCommit: true },
        '| table |\n',
      );
      expect(result.regressions.some(r => r.includes('commit'))).toBe(false);
      expect(result.sections.vsPrevious).toContain('First successful Bench');
      expect(result.regressions.some(r => r.includes('master'))).toBe(true);
    });

    it('fails when mean plan time rises more than 5% above base or previous', () => {
      const vsBase = compareStickySnapshots(
        snap(2.0, 53, 211),
        { base: snap(2.0, 53, 200), previous: snap(2.0, 53, 210) },
        refs,
        '| table |\n',
      );
      expect(vsBase.regressions.some(r => r.includes('Mesh plan ms') && r.includes('master'))).toBe(
        true,
      );
      expect(vsBase.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(false);

      // Lucky previous (faster than base) must not fail when current still
      // matches base: previous peer is max(previous, base).
      const luckyPrevious = compareStickySnapshots(
        snap(2.0, 53, 211),
        { base: snap(2.0, 53, 210), previous: snap(2.0, 53, 200) },
        refs,
        '| table |\n',
      );
      expect(luckyPrevious.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(false);
      expect(luckyPrevious.regressions.some(r => r.includes('master'))).toBe(false);

      // Previous slower than base still gates on that previous when current
      // rises more than 5% above it (and above base).
      const vsPrevious = compareStickySnapshots(
        snap(2.0, 53, 320),
        { base: snap(2.0, 53, 210), previous: snap(2.0, 53, 300) },
        refs,
        '| table |\n',
      );
      expect(vsPrevious.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(true);
      expect(vsPrevious.regressions.some(r => r.includes('master'))).toBe(true);
      expect(vsPrevious.sections.planTimesBlock).toContain('Mesh plan ms');
      expect(vsPrevious.sections.planTimesBlock).toContain('Router QP plan ms');
      expect(vsPrevious.sections.planTimesBlock).toContain('Mesh/QP');
      expect(vsPrevious.sections.planTimesBlock).toContain('vs `master`');
      expect(vsPrevious.sections.planTimesBlock).toContain('vs previous');
    });

    it('passes plan time at exactly 5% above both peers', () => {
      const result = compareStickySnapshots(
        snap(2.0, 53, 210),
        { base: snap(2.0, 53, 200), previous: snap(2.0, 53, 200) },
        refs,
        '| table |\n',
      );
      expect(result.regressions.filter(r => r.includes('Mesh plan ms'))).toEqual([]);
    });

    it('does not fail plan time only because Mesh ms exceeds Router QP ms', () => {
      const result = compareStickySnapshots(
        snap(2.0, 53, 200, 1),
        { base: snap(2.0, 53, 200, 1), previous: snap(2.0, 53, 200, 1) },
        refs,
        '| table |\n',
      );
      expect(result.regressions).toEqual([]);
      expect(result.sections.planTimesBlock).toContain('200.0');
      expect(result.sections.planTimesBlock).toContain('1.0');
    });

    it('skips a plan-time peer that has no plan-time result', () => {
      const missingBase = compareStickySnapshots(
        snap(2.0, 53, 400),
        { base: snap(2.0, 53), previous: snap(2.0, 53, 400) },
        refs,
        '| table |\n',
      );
      expect(missingBase.regressions.filter(r => r.includes('Mesh plan ms'))).toEqual([]);
      expect(missingBase.sections.planTimesBlock).toContain('no `master` plan time');

      const missingPrevious = compareStickySnapshots(
        snap(2.0, 53, 400),
        { base: snap(2.0, 53, 400), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(missingPrevious.regressions.filter(r => r.includes('Mesh plan ms'))).toEqual([]);
      expect(missingPrevious.sections.planTimesBlock).toContain('no previous plan time');
    });

    it('skips the previous plan-time peer on the first Bench of a PR', () => {
      const result = compareStickySnapshots(
        snap(2.0, 53, 400),
        { base: snap(2.0, 53, 400), previous: snap(2.0, 53, 200) },
        { ...refs, previousCommitSha: null, firstCommit: true },
        '| table |\n',
      );
      expect(result.regressions.filter(r => r.includes('Mesh plan ms'))).toEqual([]);
      expect(result.sections.planTimesBlock).toContain('first Bench on PR');
    });

    it('fails when Mesh steps exceed the query planner, base, or previous', () => {
      const withSteps = (meshSteps: number, queryPlannerSteps = 7): StickySnapshot => ({
        ratios: [{ key: 'Stitching / Apollo (node)', value: 2.0 }],
        hops: {
          queries: {
            product_page: {
              backbone: 53,
              hiveRouterRustQp: 53,
              meshSteps,
              queryPlannerSteps,
            },
          },
        },
      });
      const vsQp = compareStickySnapshots(
        withSteps(8, 7),
        { base: withSteps(7), previous: withSteps(7) },
        refs,
        '| table |\n',
      );
      expect(vsQp.regressions.some(r => r.includes('steps > Router QP'))).toBe(true);
      expect(vsQp.sections.hopsBlock).toContain('Stitching fetches');
      expect(vsQp.sections.hopsBlock).toContain('Router QP fetches');
      expect(vsQp.sections.hopsBlock).toContain('Stitching steps');
      expect(vsQp.sections.hopsBlock).toContain('Router QP steps');
      expect(vsQp.sections.hopsBlock).toContain('fetches vs `master`');
      expect(vsQp.sections.hopsBlock).toContain('fetches vs previous');
      expect(vsQp.sections.hopsBlock).toContain('steps vs `master`');
      expect(vsQp.sections.hopsBlock).toContain('steps vs previous');
      expect(vsQp.sections.stepsBlock).toBe('');
      expect(vsQp.sections.hopsBlock).not.toContain('### planning-large step counts');

      const vsBase = compareStickySnapshots(
        withSteps(8, 8),
        { base: withSteps(7, 8), previous: withSteps(8, 8) },
        refs,
        '| table |\n',
      );
      expect(vsBase.regressions.some(r => r.includes('steps > master'))).toBe(true);

      const vsPrevious = compareStickySnapshots(
        withSteps(8, 8),
        { base: withSteps(8, 8), previous: withSteps(7, 8) },
        refs,
        '| table |\n',
      );
      expect(vsPrevious.regressions.some(r => r.includes('commit `abcdef0`'))).toBe(true);
    });

    it('passes step counts that match or beat the query planner and both peers', () => {
      const snapSteps = (meshSteps: number): StickySnapshot => ({
        ratios: [{ key: 'Stitching / Apollo (node)', value: 2.0 }],
        hops: {
          queries: {
            product_page: {
              backbone: 53,
              hiveRouterRustQp: 53,
              meshSteps,
              queryPlannerSteps: 7,
            },
          },
        },
      });
      const result = compareStickySnapshots(
        snapSteps(7),
        { base: snapSteps(8), previous: snapSteps(7) },
        refs,
        '| table |\n',
      );
      expect(result.regressions.filter(r => r.includes('steps'))).toEqual([]);
    });

    it('skips a step peer that has no step result', () => {
      const current: StickySnapshot = {
        ratios: [{ key: 'Stitching / Apollo (node)', value: 2.0 }],
        hops: {
          queries: {
            product_page: {
              backbone: 53,
              hiveRouterRustQp: 53,
              meshSteps: 7,
              queryPlannerSteps: 7,
            },
          },
        },
      };
      const missing = compareStickySnapshots(
        current,
        { base: snap(2.0, 53), previous: snap(2.0, 53) },
        refs,
        '| table |\n',
      );
      expect(missing.regressions.filter(r => r.includes('steps'))).toEqual([]);
      expect(missing.sections.hopsBlock).toContain('no `master` steps');
      expect(missing.sections.hopsBlock).toContain('no previous steps');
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
    it('aggregates two-run results into a mean snapshot', () => {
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
      const snap = snapshotFromResults([mk(180), mk(220)], null, {
        runs: 2,
        queries: {
          medium: { meshMs: 12, routerQpMs: 3, ratio: 4 },
        },
      });
      expect(snap.ratios).toEqual([{ key: 'Stitching / Apollo (node)', value: 2 }]);
      expect(snap.ratioVariance?.[0]?.samples).toBe(2);
      expect(snap.ratioVariance?.[0]?.cv).toBeGreaterThan(0);
      expect(snap.planTimes?.queries.medium?.meshMs).toBe(12);
    });
  });
});
