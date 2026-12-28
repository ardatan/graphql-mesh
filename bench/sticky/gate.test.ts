import {
  aggregateStickyRatios,
  coefficientOfVariation,
  compareStickySnapshots,
  hopsExceedQp,
  hopsRegressed,
  measurementGaps,
  median,
  partsOverLimit,
  PLAN_TIME_REGRESSION_CEILING,
  planTimeRegressed,
  poolApolloGateway,
  previousOnThisMachine,
  RATIO_REGRESSION_FLOOR,
  ratioRegressed,
  rowsFromResultsJson,
  snapshotFromResults,
  STICKY_RATIO_KEYS,
  stickyRatiosFromRows,
  type BenchRow,
  type StickySnapshot,
} from './gate';
import { measurementProblem, sidesForRound, type Measurement } from './measurement';
import { latestRows, mergePlanTimes } from './results';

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
      measurement: null,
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

    it('fails when mean plan time rises more than 5% above base', () => {
      const result = compareStickySnapshots(
        snap(2.0, 53, 211),
        { base: snap(2.0, 53, 200), previous: snap(2.0, 53, 210) },
        refs,
        '| table |\n',
      );
      expect(result.regressions).toEqual([
        'product_page Mesh plan ms: 211.0 > master 200.0 (+5.5%)',
      ]);
      expect(result.sections.planTimesBlock).toContain('Mesh plan ms');
      expect(result.sections.planTimesBlock).toContain('Router QP plan ms');
      expect(result.sections.planTimesBlock).toContain('Mesh/QP');
      expect(result.sections.planTimesBlock).toContain('vs `master`');
      expect(result.sections.planTimesBlock).toContain('vs previous');
    });

    it('shows but does not fail on timings of the previous commit', () => {
      // Stitching / Apollo as measured for one PR on two runners, two commits apart.
      const result = compareStickySnapshots(
        snap(3.595, 53, 300),
        { base: snap(3.635, 53, 300), previous: snap(3.872, 53, 200) },
        refs,
        '| table |\n',
      );
      expect(result.regressions).toEqual([]);
      expect(result.sections.vsPrevious).toContain('**3.87×** (-7.2%)');
      expect(result.sections.vsPrevious).toContain('Not gated');
      expect(result.sections.vsPrevious).not.toContain('❌');
      expect(result.sections.planTimesBlock).toContain('300.0 vs 200.0 (+50.0%)');
      expect(result.sections.planTimesBlock).not.toContain('FAIL');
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

    it('says how the base was measured', () => {
      const notesFor = (measurement: Measurement, base: StickySnapshot | null = snap(2.0, 53)) =>
        compareStickySnapshots(
          snap(2.0, 53),
          { base, previous: null },
          { ...refs, measurement, firstCommit: true },
          '| table |\n',
        ).sections.notes;
      const measured: Measurement = { baseSha: '1234567890', rounds: 4, benchCode: 'same' };

      expect(notesFor(measured)).toContain('`master` (`1234567`)');
      expect(notesFor(measured)).toContain('4 alternating rounds');
      expect(notesFor(measured)).not.toContain('Over the limit');
      expect(notesFor({ ...measured, confirmed: { parts: ['gateway'], rounds: 7 } })).toContain(
        'measured for 7 rounds: gateway',
      );
      expect(notesFor(measured)).not.toContain('benchmark code');
      expect(notesFor(measured)).not.toContain('yarn.lock');
      expect(notesFor({ ...measured, benchCode: 'pr' })).toContain("this PR's version");
      expect(notesFor({ ...measured, benchCode: 'own' })).toContain('include the benchmark change');
      expect(notesFor({ ...measured, lockfileChanged: true })).toContain('yarn.lock');
      expect(notesFor({ error: 'building base failed' }, null)).not.toContain('alternating');
    });
  });

  describe('previousOnThisMachine', () => {
    const snap = (ratio: number, meshMs: number, mesh = 53): StickySnapshot => ({
      ratios: [{ key: 'Stitching / Apollo (node)', value: ratio }],
      hops: { queries: { search: { backbone: mesh, hiveRouterRustQp: 53 } } },
      planTimes: { queries: { search: { meshMs, routerQpMs: 10, ratio: meshMs / 10 } } },
    });
    const refs = {
      baseBranch: 'master',
      measurement: null,
      previousCommitSha: 'abcdef0123456789',
      firstCommit: false,
    };
    const compare = (
      current: StickySnapshot,
      base: StickySnapshot,
      previousRun: StickySnapshot,
      previousBase: StickySnapshot | null,
    ) =>
      compareStickySnapshots(
        current,
        { base, previous: previousOnThisMachine(previousRun, previousBase, base) },
        refs,
        '',
      );

    it('shows no change for the same code on a runner with other timings', () => {
      // The previous machine: higher ratio and twice the speed, for PR and base alike.
      const { regressions, sections } = compare(
        snap(3.4, 1000),
        snap(3.4, 1000),
        snap(3.8, 500),
        snap(3.8, 500),
      );
      expect(regressions).toEqual([]);
      expect(sections.vsPrevious).toContain('**3.40×** (+0.0%)');
      expect(sections.planTimesBlock).toContain('1000.0 vs 1000.0 (+0.0%)');
    });

    it('shows what this commit gave up of an earlier gain over the base', () => {
      const { sections } = compare(
        snap(3.4, 1000),
        snap(3.4, 1000),
        snap(4.18, 500),
        snap(3.8, 500),
      );
      expect(sections.vsPrevious).toContain('**3.74×** (-9.1%)');
    });

    it('compares only fetches and steps when the previous run did not measure its base', () => {
      const { regressions, sections } = compare(
        snap(3.4, 1000, 53),
        snap(3.4, 1000, 53),
        snap(9, 1, 52),
        null,
      );
      expect(regressions).toEqual([
        expect.stringContaining('search: Stitching 53 fetches > commit `abcdef0` 52'),
      ]);
      expect(sections.vsPrevious).toContain('no commit `abcdef0` baseline');
      expect(sections.planTimesBlock).toContain('no previous plan time');
    });
  });

  describe('measurementGaps', () => {
    const full: StickySnapshot = {
      ratios: STICKY_RATIO_KEYS.map(key => ({ key, value: 1 })),
      hops: { queries: { search: { backbone: 35, hiveRouterRustQp: 38 } } },
      planTimes: { queries: { medium: { meshMs: 200, routerQpMs: 4, ratio: 50 } } },
    };
    const refsFor = (measurement: Measurement | null) => ({
      baseBranch: 'master',
      measurement,
      previousCommitSha: null,
      firstCommit: true,
    });
    const measured: Measurement = { rounds: 4, benchCode: 'same' };

    it('accepts a complete comparison', () => {
      expect(measurementGaps(full, full, refsFor(measured))).toEqual([]);
    });

    it('fails with the reason when there is no usable base measurement', () => {
      expect(measurementGaps(full, null, refsFor({ error: 'building base abc failed' }))).toEqual([
        'Not compared with master: building base abc failed',
      ]);
      expect(measurementGaps(full, null, refsFor(null))).toHaveLength(1);
      expect(measurementGaps(full, null, refsFor({ benchCode: 'same' }))).toHaveLength(1);
    });

    it('reports every value that one side did not measure', () => {
      const empty: StickySnapshot = { ratios: [], hops: null, planTimes: null };
      expect(measurementGaps(full, empty, refsFor(measured))).toEqual([
        ...STICKY_RATIO_KEYS.map(key => `${key}: no result for master`),
        'medium plan time: no result for master',
        'search fetches: no result for master',
      ]);
      expect(measurementGaps(empty, full, refsFor(measured))).toHaveLength(5);
      // For example a benchmark renamed on both sides, or a sidecar that wrote nothing.
      expect(measurementGaps(empty, empty, refsFor(measured))).toEqual([
        ...STICKY_RATIO_KEYS.map(key => `${key}: no result for this PR`),
        'plan time: no results',
        'fetches: no results',
      ]);
    });

    it('allows a value the base lacks when each side ran its own benchmark code', () => {
      const base = { ...full, ratios: full.ratios.slice(1) };
      expect(measurementGaps(full, base, refsFor({ ...measured, benchCode: 'own' }))).toEqual([]);
      expect(measurementGaps(base, full, refsFor({ ...measured, benchCode: 'own' }))).toHaveLength(
        1,
      );
    });
  });

  describe('measurement rounds', () => {
    it('swaps which side goes first every round', () => {
      expect([1, 2, 3, 4].flatMap(sidesForRound)).toEqual([
        'base',
        'head',
        'head',
        'base',
        'base',
        'head',
        'head',
        'base',
      ]);
    });

    it('accepts a measurement only once every round has finished', () => {
      expect(measurementProblem({ rounds: 4 })).toBeNull();
      expect(measurementProblem({ rounds: 4, error: 'base failed' })).toBe('base failed');
      expect(measurementProblem({})).toContain('stopped before');
      expect(measurementProblem(null)).toContain('no measurement');
    });

    it('repeats only the parts with a timing over its limit', () => {
      const snap = (ratio: number, meshMs: number, fetches = 53, gateway = 1): StickySnapshot => ({
        ratios: [
          { key: 'Stitching / Apollo (node)', value: ratio },
          { key: 'Hive GW w/ Stitching / Hive GW w/ Router QP (node)', value: gateway },
        ],
        hops: { queries: { search: { backbone: fetches, hiveRouterRustQp: 53 } } },
        planTimes: { queries: { search: { meshMs, routerQpMs: 10, ratio: meshMs / 10 } } },
      });
      expect(partsOverLimit(snap(1.9, 210), snap(2, 200))).toEqual([]);
      expect(partsOverLimit(snap(1.89, 200), snap(2, 200))).toEqual(['federation']);
      expect(partsOverLimit(snap(2, 200, 53, 0.9), snap(2, 200))).toEqual(['gateway']);
      expect(partsOverLimit(snap(2, 211), snap(2, 200))).toEqual(['plans']);
      // Fetch counts do not vary between rounds, so repeating cannot change them.
      expect(partsOverLimit(snap(2, 200, 60), snap(2, 200, 53))).toEqual([]);
    });

    it('takes the fastest quarter of the plan-time processes, but at least four', () => {
      const row = (meshMs: number, routerQpMs: number) => ({
        meshMs,
        routerQpMs,
        ratio: meshMs / routerQpMs,
        meshRuns: [meshMs],
        routerQpRuns: [routerQpMs],
      });
      const times = [
        100, 180, 110, 190, 130, 170, 120, 200, 210, 220, 230, 240, 250, 260, 270, 280, 90,
      ];
      const merged = mergePlanTimes([
        { queries: { search: row(900, 10) } },
        { queries: { search: row(1100, 20) } },
        ...times.map(ms => ({ queries: { medium: row(ms, ms / 10) } })),
      ]);
      expect(merged.queries.medium).toEqual({
        meshMs: 110,
        routerQpMs: 11,
        ratio: 10,
        meshRuns: times,
        routerQpRuns: times.map(ms => ms / 10),
      });
      // Too few to drop any.
      expect(merged.queries.search!.meshMs).toBe(1000);
    });

    it('compares Stitching against one Apollo Gateway reference for both sides', () => {
      const head = [[row('Stitching', 300), row('Apollo Gateway', 110)]];
      const base = [[row('Stitching', 300), row('Apollo Gateway', 90)]];
      poolApolloGateway(head, base);
      expect(stickyRatiosFromRows(head[0]!)).toEqual(stickyRatiosFromRows(base[0]!));
      expect(stickyRatiosFromRows(head[0]!)[0]!.value).toBe(3);
    });

    it('keeps the newest row of each benchmark when later rounds ran only some', () => {
      expect(
        latestRows([
          [row('Stitching', 1), row('Apollo Gateway', 2)],
          [row('Hive GW w/ Stitching', 3)],
          [row('Hive GW w/ Stitching', 4)],
        ]).map(r => [r.name, r.hz]),
      ).toEqual([
        ['Stitching', 1],
        ['Apollo Gateway', 2],
        ['Hive GW w/ Stitching', 4],
      ]);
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
