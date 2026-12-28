/**
 * Pure sticky Bench gate. Timings are compared with the PR base only, which is
 * measured in the same job on the same machine: Mesh sticky Hz ratios may drop up
 * to 5% (`current >= base * 0.95`) and cold plan time may rise up to 5%
 * (`current <= base * 1.05`). The previous successful Bench run on the same PR used
 * another machine, so its timings are shown but never fail the gate.
 *
 * Fetch and step counts do not depend on the machine and stay strict: Stitching <=
 * Router QP, <= base and <= previous, with no %. Plan time is not gated against the
 * other planner. {@link measurementGaps} fails a comparison that did not happen.
 */
import { measurementProblem, type Measurement } from './measurement.ts';

/** Floor for sticky Hz-ratio comparisons vs base (5% drop allowed). */
export const RATIO_REGRESSION_FLOOR = 0.95;

/** Ceiling for sticky plan-time comparisons vs base (5% rise allowed). */
export const PLAN_TIME_REGRESSION_CEILING = 1.05;

export type BenchRow = {
  suite: string;
  name: string;
  hz: number;
  rme: number;
  complete: boolean;
};

export type StickyRatio = {
  key: string;
  value: number;
};

export type StickyHopQuery = {
  backbone: number;
  hiveRouterRustQp: number;
  /** Longest Fetch/BatchFetch dependsOn chain in the Mesh plan. */
  meshSteps?: number;
  /** Longest Fetch/BatchFetch dependsOn chain in the query planner plan. */
  queryPlannerSteps?: number;
};

export type PlanningLargeHops = {
  queries: Record<string, StickyHopQuery>;
  maxRatio?: number;
};

export type StickyPlanTimeQuery = {
  /** Mean cold Mesh plan time in milliseconds across the sidecar runs. */
  meshMs: number;
  /** Mean cold plan time in milliseconds for the reference planner on the same query. */
  routerQpMs: number;
  /** meshMs / routerQpMs. Shown in the sticky table. Not used by the regression gate. */
  ratio: number;
  meshRuns?: number[];
  routerQpRuns?: number[];
};

export type PlanningLargePlanTimes = {
  queries: Record<string, StickyPlanTimeQuery>;
  runs?: number;
};

export type RatioVariance = {
  key: string;
  /**
   * Gated aggregate for the sticky ratio across same-job repeats.
   * CI gates on the mean of all rounds.
   */
  median: number;
  min: number;
  max: number;
  samples: number;
  /** Coefficient of variation (stdDev / mean); 0 when mean is 0. */
  cv: number;
};

export type StickySnapshot = {
  ratios: StickyRatio[];
  hops: PlanningLargeHops | null;
  planTimes?: PlanningLargePlanTimes | null;
  /** Present when ratios were aggregated from repeated same-job runs. */
  ratioVariance?: RatioVariance[];
};

export type CompareRefs = {
  /** Branch the PR targets. */
  baseBranch: string;
  /** What was measured, for the notes below the tables. */
  measurement: Measurement | null;
  /** Short or full SHA of the previous successful Bench commit on this PR. */
  previousCommitSha: string | null;
  /** True when this is the first successful Bench on the PR (no previous). */
  firstCommit: boolean;
};

export type GateResult = {
  regressions: string[];
  snapshot: StickySnapshot;
  /** Markdown body sections (without the overall title). */
  sections: {
    table: string;
    ratioBlock: string;
    vsBase: string;
    vsPrevious: string;
    hopsBlock: string;
    stepsBlock: string;
    planTimesBlock: string;
    notes: string;
  };
};

/** Prefer short sticky labels; still match pre-rename master baselines. */
export const NAME_ALIASES: Record<string, string[]> = {
  'Hive GW w/ Stitching': ['Hive GW w/ Stitching', 'Hive Gateway w/ Tools'],
  'Hive GW w/ Router QP': ['Hive GW w/ Router QP', 'Hive Gateway w/ Hive Router Query Planner'],
  // Classic normalizedExecutor lane; keep pre-rename "Stitching" for master baselines.
  Stitching: ['Stitching (classic)', 'Stitching'],
  'Stitching (backbone)': ['Stitching (backbone)'],
  'Router QP': ['Router QP'],
  'Apollo Gateway': ['Apollo Gateway'],
};

export function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function suiteFromPath(p: string): string {
  return String(p || '')
    .split('/')
    .slice(-2)
    .join('/')
    .replace(/\.bench\.ts$/, '');
}

/** Parse Vitest 4 or 5 bench JSON into flat rows. */
export function rowsFromResultsJson(data: unknown): BenchRow[] {
  const out: BenchRow[] = [];
  if (!data || typeof data !== 'object') {
    return out;
  }
  const root = data as Record<string, unknown>;
  // Vitest 4 bench JSON: files[].groups[].benchmarks[].{name,hz,rme}
  if (Array.isArray(root.files)) {
    for (const file of root.files as Array<Record<string, unknown>>) {
      const suite = suiteFromPath(String(file.filepath || file.name || ''));
      for (const group of (file.groups as Array<Record<string, unknown>>) || []) {
        for (const b of (group.benchmarks as Array<Record<string, unknown>>) || []) {
          const hz = b.hz as number;
          const rme = b.rme as number;
          out.push({
            suite,
            name: String(b.name || ''),
            hz,
            rme,
            complete: isFiniteNumber(hz) && isFiniteNumber(rme),
          });
        }
      }
    }
    return out;
  }
  // Vitest 5 json reporter: testResults[].assertionResults[].benchmarks[].tasks[]
  if (Array.isArray(root.testResults)) {
    for (const file of root.testResults as Array<Record<string, unknown>>) {
      const suite = suiteFromPath(String(file.name || ''));
      for (const assertion of (file.assertionResults as Array<Record<string, unknown>>) || []) {
        for (const group of (assertion.benchmarks as Array<Record<string, unknown>>) || []) {
          for (const task of (group.tasks as Array<Record<string, unknown>>) || []) {
            const throughput = task.throughput as { mean?: number; rme?: number } | undefined;
            const hz = throughput?.mean as number;
            const rme = throughput?.rme as number;
            out.push({
              suite,
              name: String(task.name || ''),
              hz,
              rme,
              complete: isFiniteNumber(hz) && isFiniteNumber(rme),
            });
          }
        }
      }
    }
  }
  return out;
}

export function findNamed(list: BenchRow[], canonical: string): BenchRow | null {
  const aliases = NAME_ALIASES[canonical] || [canonical];
  return list.find(r => aliases.includes(r.name) && r.complete) || null;
}

/** Same-run sticky ratios (higher is better). */
export function stickyRatiosFromRows(list: BenchRow[]): StickyRatio[] {
  const stitch = findNamed(list, 'Stitching');
  const stitchBackbone = findNamed(list, 'Stitching (backbone)');
  const routerQp = findNamed(list, 'Router QP');
  const apollo = findNamed(list, 'Apollo Gateway');
  const hiveStitch = findNamed(list, 'Hive GW w/ Stitching');
  const hiveRouter = findNamed(list, 'Hive GW w/ Router QP');
  const out: StickyRatio[] = [];
  if (stitch && apollo && apollo.hz > 0) {
    out.push({ key: 'Stitching / Apollo (node)', value: stitch.hz / apollo.hz });
  }
  if (stitchBackbone && routerQp && routerQp.hz > 0) {
    out.push({
      key: 'Stitching (backbone) / Router QP (node)',
      value: stitchBackbone.hz / routerQp.hz,
    });
  }
  if (hiveStitch && hiveRouter && hiveRouter.hz > 0) {
    out.push({
      key: 'Hive GW w/ Stitching / Hive GW w/ Router QP (node)',
      value: hiveStitch.hz / hiveRouter.hz,
    });
  }
  return out;
}

export function median(values: number[]): number {
  if (!values.length) {
    return Number.NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  return sorted[mid]!;
}

export function mean(values: number[]): number {
  if (!values.length) {
    return Number.NaN;
  }
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Mean of the fastest quarter, but of at least four values. Other load on the machine
 * only ever adds time, so the slower repeats of a timing say more about the machine
 * than about the code. A single fastest value would be down to luck.
 */
export function fastestQuarterMean(times: number[]): number {
  return mean([...times].sort((a, b) => a - b).slice(0, Math.max(4, Math.ceil(times.length / 4))));
}

export function stdDev(values: number[]): number {
  if (values.length < 2) {
    return 0;
  }
  const m = mean(values);
  const varSum = values.reduce((acc, v) => acc + (v - m) ** 2, 0);
  return Math.sqrt(varSum / (values.length - 1));
}

export function coefficientOfVariation(values: number[]): number {
  const m = mean(values);
  if (!isFiniteNumber(m) || m === 0) {
    return 0;
  }
  return stdDev(values) / Math.abs(m);
}

/**
 * Aggregate sticky ratios across repeated same-job Vitest result files.
 * Gates on the mean per key and reports run-to-run variance.
 * Callers gate on the mean with the 5% ratio floor.
 */
export function aggregateStickyRatios(repeats: BenchRow[][]): {
  ratios: StickyRatio[];
  variance: RatioVariance[];
} {
  const byKey = new Map<string, number[]>();
  for (const rows of repeats) {
    for (const r of stickyRatiosFromRows(rows)) {
      const list = byKey.get(r.key) || [];
      list.push(r.value);
      byKey.set(r.key, list);
    }
  }
  const ratios: StickyRatio[] = [];
  const variance: RatioVariance[] = [];
  for (const [key, samples] of byKey) {
    const gated = mean(samples);
    ratios.push({ key, value: gated });
    variance.push({
      key,
      median: gated,
      min: Math.min(...samples),
      max: Math.max(...samples),
      samples: samples.length,
      cv: coefficientOfVariation(samples),
    });
  }
  return { ratios, variance };
}

/**
 * Apollo Gateway runs no code from this repository. With the same dependencies and
 * benchmark code, base and PR therefore sample the same thing, and it is the noisiest
 * cell, so give both sides the mean of all its samples as their common reference.
 */
export function poolApolloGateway(head: BenchRow[][], base: BenchRow[][]): void {
  const cells = [...head, ...base].flatMap(rows => findNamed(rows, 'Apollo Gateway') ?? []);
  const hz = mean(cells.map(cell => cell.hz));
  for (const cell of cells) {
    cell.hz = hz;
  }
}

export function snapshotFromResults(
  resultsJsonList: unknown[],
  hops: PlanningLargeHops | null,
  planTimes: PlanningLargePlanTimes | null = null,
): StickySnapshot {
  return snapshotFromRows(resultsJsonList.map(rowsFromResultsJson), hops, planTimes);
}

export function snapshotFromRows(
  rows: BenchRow[][],
  hops: PlanningLargeHops | null,
  planTimes: PlanningLargePlanTimes | null = null,
): StickySnapshot {
  const repeats = rows.filter(r => r.length > 0);
  if (!repeats.length) {
    return { ratios: [], hops, planTimes, ratioVariance: [] };
  }
  if (repeats.length === 1) {
    return {
      ratios: stickyRatiosFromRows(repeats[0]!),
      hops,
      planTimes,
      ratioVariance: stickyRatiosFromRows(repeats[0]!).map(r => ({
        key: r.key,
        median: r.value,
        min: r.value,
        max: r.value,
        samples: 1,
        cv: 0,
      })),
    };
  }
  const { ratios, variance } = aggregateStickyRatios(repeats);
  return { ratios, hops, planTimes, ratioVariance: variance };
}

/**
 * Higher is better: fail when current drops more than 5% below peer
 * (`current < peer * RATIO_REGRESSION_FLOOR`). Equal to the floor is OK.
 */
export function ratioRegressed(current: number, peer: number): boolean {
  return isFiniteNumber(current) && isFiniteNumber(peer) && current < peer * RATIO_REGRESSION_FLOOR;
}

/** Lower Mesh hop count is better: fail when current is strictly above peer. */
export function hopsRegressed(currentMesh: number, peerMesh: number): boolean {
  return isFiniteNumber(currentMesh) && isFiniteNumber(peerMesh) && currentMesh > peerMesh;
}

export function hopsExceedQp(mesh: number, qp: number): boolean {
  return isFiniteNumber(mesh) && isFiniteNumber(qp) && mesh > qp;
}

/**
 * Lower plan time is better: fail when current rises more than 5% above peer
 * (`current > peer * PLAN_TIME_REGRESSION_CEILING`). Equal to the ceiling is OK.
 */
export function planTimeRegressed(currentMs: number, peerMs: number): boolean {
  return (
    isFiniteNumber(currentMs) &&
    isFiniteNumber(peerMs) &&
    peerMs > 0 &&
    currentMs > peerMs * PLAN_TIME_REGRESSION_CEILING
  );
}

/** The parts of the bench job that can be repeated on their own. */
export type BenchPart = 'federation' | 'gateway' | 'plans';

/** Which parts have a timing over its limit vs a base measured on the same machine. */
export function partsOverLimit(current: StickySnapshot, base: StickySnapshot): BenchPart[] {
  const parts = new Set<BenchPart>();
  for (const { key, value } of current.ratios) {
    if (ratioRegressed(value, base.ratios.find(r => r.key === key)?.value ?? Number.NaN)) {
      parts.add(key.startsWith('Hive GW') ? 'gateway' : 'federation');
    }
  }
  for (const [name, { meshMs }] of Object.entries(current.planTimes?.queries ?? {})) {
    if (planTimeRegressed(meshMs, base.planTimes?.queries[name]?.meshMs ?? Number.NaN)) {
      parts.add('plans');
    }
  }
  return [...parts];
}

export function planTimeRatio(meshMs: number, routerQpMs: number): number {
  if (!isFiniteNumber(meshMs) || !isFiniteNumber(routerQpMs) || routerQpMs <= 0) {
    return Number.NaN;
  }
  return meshMs / routerQpMs;
}

/** Every sticky ratio the gate expects; a benchmark rename must not drop one unnoticed. */
export const STICKY_RATIO_KEYS = [
  'Stitching / Apollo (node)',
  'Stitching (backbone) / Router QP (node)',
  'Hive GW w/ Stitching / Hive GW w/ Router QP (node)',
];

/**
 * The previous Bench of a PR ran on another machine, where both the Hz ratios and
 * the plan times come out differently for the same code. Each run also measures its
 * base, so scale the previous values by `base now / base then`. What is left is how
 * far each PR commit is from the base. Still for display only: both runs add their
 * own noise. Fetch and step counts need no scaling.
 */
export function previousOnThisMachine(
  previous: StickySnapshot,
  previousBase: StickySnapshot | null,
  base: StickySnapshot | null,
): StickySnapshot {
  const scaled = (value: number, then: number | undefined, now: number | undefined) =>
    isFiniteNumber(then) && then > 0 && isFiniteNumber(now) ? value * (now / then) : Number.NaN;
  const ratioIn = (snapshot: StickySnapshot | null, key: string) =>
    snapshot?.ratios.find(r => r.key === key)?.value;
  const planTimes: Record<string, StickyPlanTimeQuery> = {};
  for (const [name, row] of Object.entries(previous.planTimes?.queries ?? {})) {
    planTimes[name] = {
      ...row,
      meshMs: scaled(
        row.meshMs,
        previousBase?.planTimes?.queries[name]?.meshMs,
        base?.planTimes?.queries[name]?.meshMs,
      ),
    };
  }
  return {
    ratios: previous.ratios.map(({ key, value }) => ({
      key,
      value: scaled(value, ratioIn(previousBase, key), ratioIn(base, key)),
    })),
    hops: previous.hops,
    planTimes: { queries: planTimes },
  };
}

/**
 * Values that should have been compared with the base but were not measured on one
 * side. The gate fails on these: a comparison that did not happen is not a pass.
 */
export function measurementGaps(
  current: StickySnapshot,
  base: StickySnapshot | null,
  refs: CompareRefs,
): string[] {
  const problem = measurementProblem(refs.measurement);
  if (problem) {
    return [`Not compared with ${refs.baseBranch}: ${problem}`];
  }
  const gaps: string[] = [];
  const check = (what: string, onPr: unknown, onBase: unknown) => {
    if (!isFiniteNumber(onPr)) {
      gaps.push(`${what}: no result for this PR`);
    } else if (!isFiniteNumber(onBase) && refs.measurement?.benchCode !== 'own') {
      // A side that ran its own benchmark code can lack what this PR adds.
      gaps.push(`${what}: no result for ${refs.baseBranch}`);
    }
  };
  for (const key of STICKY_RATIO_KEYS) {
    const find = (snapshot: StickySnapshot | null) =>
      snapshot?.ratios.find(r => r.key === key)?.value;
    check(key, find(current), find(base));
  }
  const checkQueries = <T>(
    what: string,
    onPr: Record<string, T> = {},
    onBase: Record<string, T> = {},
    value: (row: T | undefined) => unknown,
  ) => {
    const names = Object.keys({ ...onPr, ...onBase });
    if (!names.length) {
      gaps.push(`${what}: no results`);
    }
    for (const name of names) {
      check(`${name} ${what}`, value(onPr[name]), value(onBase[name]));
    }
  };
  checkQueries(
    'plan time',
    current.planTimes?.queries,
    base?.planTimes?.queries,
    row => row?.meshMs,
  );
  checkQueries('fetches', current.hops?.queries, base?.hops?.queries, row => row?.backbone);
  return gaps;
}

function shortSha(sha: string | null | undefined): string {
  if (!sha) {
    return '';
  }
  return sha.length > 7 ? sha.slice(0, 7) : sha;
}

export function compareStickySnapshots(
  current: StickySnapshot,
  peers: {
    base: StickySnapshot | null;
    previous: StickySnapshot | null;
  },
  refs: CompareRefs,
  tableMarkdown: string,
): GateResult {
  const regressions: string[] = [];
  const baseBranch = refs.baseBranch || 'master';
  const prevLabel = refs.previousCommitSha
    ? `commit \`${shortSha(refs.previousCommitSha)}\``
    : 'previous commit';

  // --- ratios vs base ---
  const vsBaseLines: string[] = [];
  if (peers.base) {
    const baseByKey = new Map(peers.base.ratios.map(r => [r.key, r.value]));
    for (const pr of current.ratios) {
      const base = baseByKey.get(pr.key);
      if (!isFiniteNumber(base) || base <= 0) {
        vsBaseLines.push(
          `- ${pr.key}: PR **${pr.value.toFixed(2)}×** (no \`${baseBranch}\` baseline)`,
        );
        continue;
      }
      const delta = (pr.value - base) / base;
      const pct = `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;
      const bad = ratioRegressed(pr.value, base);
      if (bad) {
        regressions.push(
          `${pr.key}: ${pr.value.toFixed(2)}× < ${baseBranch} ${base.toFixed(2)}× (${pct})`,
        );
      }
      vsBaseLines.push(
        `- ${pr.key}: PR **${pr.value.toFixed(2)}×** vs \`${baseBranch}\` **${base.toFixed(2)}×** (${pct})${bad ? ' ❌' : ''}`,
      );
    }
  }

  // --- ratios vs previous commit ---
  const vsPrevLines: string[] = [];
  if (peers.previous && !refs.firstCommit) {
    const prevByKey = new Map(peers.previous.ratios.map(r => [r.key, r.value]));
    for (const pr of current.ratios) {
      const prev = prevByKey.get(pr.key);
      if (!isFiniteNumber(prev) || prev <= 0) {
        vsPrevLines.push(`- ${pr.key}: PR **${pr.value.toFixed(2)}×** (no ${prevLabel} baseline)`);
        continue;
      }
      const delta = (pr.value - prev) / prev;
      const pct = `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;
      vsPrevLines.push(
        `- ${pr.key}: PR **${pr.value.toFixed(2)}×** vs ${prevLabel} **${prev.toFixed(2)}×** (${pct})`,
      );
    }
  }

  // --- hops and steps, one row per query ---
  const hopLines: string[] = [];
  if (current.hops?.queries) {
    let anySteps = false;
    hopLines.push(
      '',
      '### planning-large fetch and step counts',
      '',
      `| Query | Stitching fetches | Router QP fetches | Stitching steps | Router QP steps | fetches vs \`${baseBranch}\` | fetches vs previous | steps vs \`${baseBranch}\` | steps vs previous |`,
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    );
    for (const [name, row] of Object.entries(current.hops.queries)) {
      const backbone = row.backbone;
      const hive = row.hiveRouterRustQp;
      const baseHop = peers.base?.hops?.queries?.[name]?.backbone;
      const prevHop = peers.previous?.hops?.queries?.[name]?.backbone;
      let hopsVsBase = '—';
      let hopsVsPrev = '—';
      let hopBad = false;

      if (hopsExceedQp(backbone, hive)) {
        hopBad = true;
        regressions.push(`${name}: Stitching ${backbone} fetches > Router QP ${hive}`);
      }
      if (isFiniteNumber(baseHop)) {
        const d = backbone - baseHop;
        hopsVsBase = `${backbone} vs ${baseHop} (${d >= 0 ? '+' : ''}${d})`;
        if (hopsRegressed(backbone, baseHop)) {
          hopBad = true;
          regressions.push(
            `${name}: Stitching ${backbone} fetches > ${baseBranch} ${baseHop} (+${d})`,
          );
        }
      } else if (isFiniteNumber(backbone)) {
        hopsVsBase = `${backbone} (no \`${baseBranch}\` fetches)`;
      }
      if (isFiniteNumber(prevHop) && !refs.firstCommit) {
        const d = backbone - prevHop;
        hopsVsPrev = `${backbone} vs ${prevHop} (${d >= 0 ? '+' : ''}${d})`;
        if (hopsRegressed(backbone, prevHop)) {
          hopBad = true;
          regressions.push(
            `${name}: Stitching ${backbone} fetches > ${prevLabel} ${prevHop} (+${d})`,
          );
        }
      } else if (refs.firstCommit) {
        hopsVsPrev = 'first Bench on PR';
      } else if (isFiniteNumber(backbone)) {
        hopsVsPrev = `${backbone} (no previous fetches)`;
      }

      const meshSteps = row.meshSteps;
      const qpSteps = row.queryPlannerSteps;
      const hasSteps = isFiniteNumber(meshSteps) && isFiniteNumber(qpSteps);
      let meshStepsCell = '—';
      let qpStepsCell = '—';
      let stepsVsBase = '—';
      let stepsVsPrev = '—';
      let stepBad = false;
      if (hasSteps) {
        anySteps = true;
        meshStepsCell = String(meshSteps);
        qpStepsCell = String(qpSteps);
        const baseSteps = peers.base?.hops?.queries?.[name]?.meshSteps;
        const prevSteps = peers.previous?.hops?.queries?.[name]?.meshSteps;
        if (hopsExceedQp(meshSteps, qpSteps)) {
          stepBad = true;
          regressions.push(`${name}: Stitching ${meshSteps} steps > Router QP ${qpSteps}`);
        }
        if (isFiniteNumber(baseSteps)) {
          const d = meshSteps - baseSteps;
          stepsVsBase = `${meshSteps} vs ${baseSteps} (${d >= 0 ? '+' : ''}${d})`;
          if (hopsRegressed(meshSteps, baseSteps)) {
            stepBad = true;
            regressions.push(
              `${name}: Stitching ${meshSteps} steps > ${baseBranch} ${baseSteps} (+${d})`,
            );
          }
        } else {
          stepsVsBase = `${meshSteps} (no \`${baseBranch}\` steps)`;
        }
        if (isFiniteNumber(prevSteps) && !refs.firstCommit) {
          const d = meshSteps - prevSteps;
          stepsVsPrev = `${meshSteps} vs ${prevSteps} (${d >= 0 ? '+' : ''}${d})`;
          if (hopsRegressed(meshSteps, prevSteps)) {
            stepBad = true;
            regressions.push(
              `${name}: Stitching ${meshSteps} steps > ${prevLabel} ${prevSteps} (+${d})`,
            );
          }
        } else if (refs.firstCommit) {
          stepsVsPrev = 'first Bench on PR';
        } else {
          stepsVsPrev = `${meshSteps} (no previous steps)`;
        }
      }

      hopLines.push(
        `| \`${name}\` | ${backbone}${hopBad ? ' ❌' : ''} | ${hive} | ${meshStepsCell}${stepBad ? ' ❌' : ''} | ${qpStepsCell} | ${hopsVsBase} | ${hopsVsPrev} | ${stepsVsBase} | ${stepsVsPrev} |`,
      );
    }
    if (isFiniteNumber(current.hops.maxRatio)) {
      hopLines.push(
        '',
        `**max Stitching/Router QP fetch ratio:** **${current.hops.maxRatio.toFixed(2)}×**`,
      );
    }
    hopLines.push(
      '',
      `_Fetch gate: Stitching fetches <= Router QP fetches, and Stitching fetches <= \`${baseBranch}\` and previous commit (strict; no fetch %)._`,
    );
    if (anySteps) {
      hopLines.push(
        `_Step gate: Stitching steps <= Router QP steps, and Stitching steps <= \`${baseBranch}\` and previous commit (strict; no step %)._`,
      );
    }
  }

  const planTimeLines: string[] = [];
  if (current.planTimes?.queries) {
    planTimeLines.push(
      '',
      '### planning-large cold plan time',
      '',
      `| Query | Mesh plan ms | Router QP plan ms | Mesh/QP | vs \`${baseBranch}\` | vs previous |`,
      '|---|---:|---:|---:|---:|---:|',
    );
    for (const [name, row] of Object.entries(current.planTimes.queries)) {
      const meshMs = row.meshMs;
      const routerQpMs = row.routerQpMs;
      const ratio = isFiniteNumber(row.ratio) ? row.ratio : planTimeRatio(meshMs, routerQpMs);
      const baseMs = peers.base?.planTimes?.queries?.[name]?.meshMs;
      const prevMs = peers.previous?.planTimes?.queries?.[name]?.meshMs;
      let vsBase = 'n/a';
      let vsPrev = 'n/a';
      let planBad = false;

      if (isFiniteNumber(baseMs)) {
        const delta = (meshMs - baseMs) / baseMs;
        const pct = `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;
        vsBase = `${meshMs.toFixed(1)} vs ${baseMs.toFixed(1)} (${pct})`;
        if (planTimeRegressed(meshMs, baseMs)) {
          planBad = true;
          regressions.push(
            `${name} Mesh plan ms: ${meshMs.toFixed(1)} > ${baseBranch} ${baseMs.toFixed(1)} (${pct})`,
          );
        }
      } else if (isFiniteNumber(meshMs)) {
        vsBase = `${meshMs.toFixed(1)} (no \`${baseBranch}\` plan time)`;
      }
      if (isFiniteNumber(prevMs) && !refs.firstCommit) {
        const delta = (meshMs - prevMs) / prevMs;
        const pct = `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;
        vsPrev = `${meshMs.toFixed(1)} vs ${prevMs.toFixed(1)} (${pct})`;
      } else if (refs.firstCommit) {
        vsPrev = 'first Bench on PR';
      } else if (isFiniteNumber(meshMs)) {
        vsPrev = `${meshMs.toFixed(1)} (no previous plan time)`;
      }
      const ratioText = isFiniteNumber(ratio) ? `${ratio.toFixed(2)}x` : 'n/a';
      planTimeLines.push(
        `| \`${name}\` | ${meshMs.toFixed(1)} | ${routerQpMs.toFixed(1)} | ${ratioText} | ${vsBase} | ${vsPrev}${planBad ? ' FAIL' : ''} |`,
      );
    }
    planTimeLines.push(
      '',
      `_Plan-time gate: Mesh plan ms <= \`${baseBranch}\` * 1.05 (lower is better). The previous commit is shown for comparison only. Router QP ms and Mesh/QP are shown for comparison and are not a Mesh <= QP gate._`,
    );
  }

  const ratioLines = current.ratios.map(r => `**${r.key}:** **${r.value.toFixed(2)}×**`);
  let varianceNote = '';
  if (current.ratioVariance?.length && current.ratioVariance.some(v => v.samples > 1)) {
    const parts = current.ratioVariance.map(
      v =>
        `${v.key}: mean ${v.median.toFixed(2)}× (n=${v.samples}, min ${v.min.toFixed(2)}×, max ${v.max.toFixed(2)}×, CV ${(v.cv * 100).toFixed(1)}%)`,
    );
    varianceNote = `\n_Run-to-run sticky ratio variance (same job repeats; gate uses the mean with a 5% ratio floor vs \`${baseBranch}\`):_\n${parts.map(p => `- ${p}`).join('\n')}\n`;
  }

  let vsBase = '';
  if (peers.base) {
    vsBase = [
      '',
      `### vs \`${baseBranch}\` (sticky ratios)`,
      '',
      ...vsBaseLines,
      '',
      `_Gate: fail if a sticky Hz ratio drops more than 5% below \`${baseBranch}\` (OK when current >= base * 0.95)._`,
    ].join('\n');
  } else {
    vsBase = `\n_\`${baseBranch}\` was not measured; there is no base comparison._\n`;
  }

  let vsPrevious = '';
  if (refs.firstCommit) {
    vsPrevious = '\n_First successful Bench on this PR; no previous commit to compare with._\n';
  } else if (peers.previous) {
    vsPrevious = [
      '',
      `### vs previous ${prevLabel} (sticky ratios)`,
      '',
      ...vsPrevLines,
      '',
      `_Not gated: the previous commit ran on another machine. Its ratios and plan times are scaled by how \`${baseBranch}\` measured then and now._`,
    ].join('\n');
  } else {
    vsPrevious =
      '\n_No previous successful Bench artifact on this PR; no previous commit to compare with._\n';
  }

  const notes: string[] = [varianceNote];
  if (peers.base && refs.measurement) {
    const { baseSha, rounds, confirmed, benchCode, lockfileChanged } = refs.measurement;
    notes.push(
      `\n_\`${baseBranch}\` (\`${shortSha(baseSha)}\`) and this PR were measured in one job on one machine, in ${rounds} alternating rounds._\n`,
    );
    if (confirmed) {
      notes.push(
        `\n_Over the limit after ${rounds} rounds, so measured for ${confirmed.rounds} rounds: ${confirmed.parts.join(', ')}._\n`,
      );
    }
    if (benchCode === 'pr') {
      notes.push(
        `\n_The benchmark code differs from \`${baseBranch}\`; both sides ran this PR's version._\n`,
      );
    } else if (benchCode === 'own') {
      notes.push(
        `\n_This PR's benchmark code does not run on \`${baseBranch}\`, so each side ran its own version. The differences above include the benchmark change._\n`,
      );
    }
    if (lockfileChanged) {
      notes.push(
        `\n_\`yarn.lock\` differs from \`${baseBranch}\`; each side ran with its own dependencies._\n`,
      );
    }
  }

  return {
    regressions,
    snapshot: current,
    sections: {
      table: tableMarkdown,
      ratioBlock: ratioLines.length ? `\n${ratioLines.join('\n')}\n` : '',
      vsBase,
      vsPrevious,
      hopsBlock: hopLines.join('\n'),
      stepsBlock: '',
      planTimesBlock: planTimeLines.join('\n'),
      notes: notes.join(''),
    },
  };
}

export function formatHz(r: BenchRow | null | undefined): string {
  if (r == null || !r.complete) {
    return '—';
  }
  return `${r.hz.toFixed(2)} Hz ±${r.rme.toFixed(2)}%`;
}

export function buildResultsTable(node: BenchRow[], bun: BenchRow[]): string {
  const byKey = new Map<string, { suite: string; name: string; node?: BenchRow; bun?: BenchRow }>();
  for (const r of node) {
    byKey.set(`${r.suite}::${r.name}`, { suite: r.suite, name: r.name, node: r });
  }
  for (const r of bun) {
    const k = `${r.suite}::${r.name}`;
    const cur = byKey.get(k) || { suite: r.suite, name: r.name };
    cur.bun = r;
    byKey.set(k, cur);
  }
  let table = `| Suite | Benchmark | Node | Bun |\n|---|---|---:|---:|\n`;
  for (const row of byKey.values()) {
    table += `| \`${row.suite}\` | ${row.name} | ${formatHz(row.node)} | ${formatHz(row.bun)} |\n`;
  }
  return table;
}
