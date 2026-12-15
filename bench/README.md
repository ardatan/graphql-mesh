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

CI duration knobs: `BENCH_DURATION`, `BENCH_WARMUP_TIME`, `BENCH_WARMUP_ITERATIONS`. Node sticky
runs set `BENCH_STICKY_REPEATS=2` and gate on the **mean** of the two same-job sticky ratios
(run-to-run CV is reported). Hz ratios may drop up to 5% vs each peer
(`current >= reference * 0.95`).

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
- `bench/federation/raw-forward.bench.ts` compares regular stitching with `requestRawResponse` for
  one subgraph returning 6 KB, 600 KB and 6 MB catalogs. Both paths use the HTTP executor with an
  in-memory fetch and produce UTF-8 bytes. Before timing, the suite checks that only the forwarding
  path uses the lazy serializer and both return the exact expected body in one fetch. Run just this
  comparison with `yarn bench raw-forward --reporter=verbose` after building. The CI summary lists
  each pair alongside the existing benchmarks. These rows do not change the regression thresholds.

## Sticky gate

Logic lives in `bench/sticky/` (unit-tested). Compare against both:

1. The PR **base** Bench snapshot (stack-aware: exact base SHA, else latest successful
   `push`/`workflow_dispatch` on the base branch, else `master`)
2. The **previous successful Bench commit** on the same PR (artifact from an earlier PR run; first
   Bench on the PR skips this peer)

Sticky values:

- `Stitching / Apollo (node)` (higher is better; OK if `current >= peer * 0.95`)
- `Hive GW w/ Stitching / Hive GW w/ Router QP (node)` (higher is better; same 5% floor)
- `Stitching (backbone) / Router QP (node)` when present (higher is better; same 5% floor)
- planning-large Mesh hop counts per query (lower is better; Mesh hops `<=` Hive Router Rust QP
  fetches, and Mesh hops `<=` base / previous; hops stay strict with no %)
- planning-large cold plan time per query: Mesh plan ms, Router QP plan ms, and Mesh/QP (lower Mesh
  plan ms is better). The gate fails when mean Mesh plan ms is more than 5% above the base peer or
  the previous commit (`current > reference * 1.05`). A missing peer is skipped. Mesh plan ms above
  Router QP plan ms does not fail the gate.

Hop and plan-time sidecar: `bench/write-planning-large-hops.mts` writes
`bench/planning-large-hops.json` and `bench/planning-large-plan-times.json`. The plan-time sidecar
warms the planner, times two cold runs, and stores the mean. Queries are `medium`, `checkout`,
`order_history`, `search`, and `product_page`. Unit fold-gates assert the same strict hop rule.
