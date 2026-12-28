# Hive Gateway performance benches (Mesh-owned packages)

Package-level federation/stitch benches from Hive Gateway live here and run in Mesh CI
(`.github/workflows/bench.yml`).

They exercise Mesh-owned packages (`@graphql-tools/federation`, `delegate`, `executor`, …) with the
same Apollo Gateway vs stitching comparison that Gateway used under `bench/federation`.

Gateway full-stack e2e benches/memtests remain in `graphql-hive/gateway`. Mesh also runs a **Gateway
memtest** impact job (`.github/workflows/gateway-memtest.yml`) that builds these packages and
portals them into a Gateway checkout for federation-related leak scenarios.

```bash
yarn build
yarn bench
```

CI knobs: `BENCH_DURATION`, `BENCH_WARMUP_TIME` and `BENCH_WARMUP_ITERATIONS`, plus `BENCH_ROUNDS`
and `BENCH_MAX_ROUNDS` on pull requests (see below). Pushes to `master`, manual runs and Bun use
`BENCH_STICKY_REPEATS` instead and compare with nothing.

## Suites

- `bench/federation/federation.bench.ts` - in-process Apollo Gateway, `Stitching (classic)`
  (`normalizedExecutor` on `getStitchedSchemaFromSupergraphSdl`), `Stitching (backbone)`
  (`getBackboneExecutorBySchema`), and `Router QP`
  (`createUnifiedGraphHandler({ entityReuse: ENTITY_REUSE_ENABLED })`). No HTTP, no Hive Gateway
  binary. Router QP uses entity reuse so Mesh stitch/backbone (on by default for queries) and Router
  QP compare with the same reuse policy (`ENTITY_REUSE_ENABLED` in `benchConfig.ts`; Gateway #2816).
- `bench/federation-example/federation-example.bench.ts` - HTTP load against `@graphql-hive/gateway`
  binary, Tools QP vs `HIVE_ROUTER_RUNTIME` (needs `@graphql-hive/router-runtime`). Ported from
  Gateway `e2e/federation-example/federation-example.bench.ts`. When `ENTITY_REUSE_ENABLED`, the
  Router QP process sets `HIVE_ROUTER_RUNTIME_ENTITY_REUSE=1` (Gateway #2816); Stitching already
  runs Mesh entity reuse.

## Sticky gate

Logic lives in `bench/sticky/` (unit-tested). On a pull request the node job measures the base
commit and the PR on the same machine, because results from different runners are not comparable:

1. `prepareBase.mts` checks out the first parent of the PR merge commit in a separate worktree, then
   installs and builds it. If the PR changes benchmark code, fixtures or `e2e/utils`, both sides run
   the PR's version. If that does not run on the base, each side runs its own and the comment says
   so.
2. `runRounds.mts` measures both sides in `BENCH_ROUNDS` alternating rounds, each measurement in a
   fresh process. If a timing is over its limit after that, only that part (in-process benchmarks,
   HTTP benchmarks or plan times) continues up to `BENCH_MAX_ROUNDS`, and all its rounds are judged
   together. A new suite directory runs on pull requests only once it is added to `PARTS` there.
3. `runStickyGate.mts` compares the two and writes the comment. A base or a value that could not be
   measured fails the gate with the reason.

The **previous successful Bench commit** on the same PR ran on another machine. Its fetch and step
counts are compared strictly. Its Hz ratios and plan times are scaled by how the base differed
between the two runs and only shown.

Sticky values:

- `Stitching / Apollo (node)` (higher is better; OK if `current >= base * 0.95`)
- `Hive GW w/ Stitching / Hive GW w/ Router QP (node)` (higher is better; same 5% floor)
- `Stitching (backbone) / Router QP (node)` when present (higher is better; same 5% floor)
- planning-large Mesh hop counts per query (lower is better; Mesh hops `<=` Hive Router Rust QP
  fetches, and Mesh hops `<=` base / previous; hops stay strict with no %)
- planning-large Mesh step counts per query (lower is better; Mesh steps `<=` query planner steps,
  and Mesh steps `<=` base / previous; steps stay strict with no %)
- planning-large cold plan time per query: Mesh plan ms, Router QP plan ms, and Mesh/QP (lower Mesh
  plan ms is better). The gate fails when Mesh plan ms is more than 5% above the base
  (`current > base * 1.05`). Mesh plan ms above Router QP plan ms does not fail the gate.

Hop, step, and plan-time sidecar: `bench/write-planning-large-hops.mts` writes
`bench/planning-large-hops.json` and `bench/planning-large-plan-times.json`. The hops file also
stores Mesh steps and query planner steps. The plan-time sidecar warms the planner, times two cold
runs, and stores the mean. The gate uses the mean of the fastest quarter of the processes per query
(at least four), which drops the ones disturbed by the machine. Queries are `medium`, `checkout`,
`order_history`, `search`, and `product_page`. Unit fold-gates assert the same strict hop rule. Unit
planning-quality checks assert the same strict step rule.
