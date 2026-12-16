import { defineConfig } from 'vitest/config';

// Vite otherwise bypasses node_modules to native Node; Mesh workspace packages
// that match tsconfig paths / duplicate graphql copies need to be inlined
// (same as Hive Gateway). Keep published @graphql-tools/utils and
// @graphql-tools/executor external so federation benches do not pay Vite
// export-getter tax on Path.addPath / CompactExecutionResultMap (see
// https://vitest.dev/guide/benchmarking#module-runner-overhead).
const inline = [
  /@graphql-mesh\/.*/,
  /@graphql-tools\/(?!utils(?:\/|$)|executor(?:\/|$)).*/,
  /@omnigraph\/.*/,
  /@apollo\/.*/,
  /@graphql-hive\/.*/,
];

export default defineConfig({
  resolve: {
    alias: [
      // graphql 17 resolves through its exports map; pin CJS entry so Vite and
      // Node share one instance (see Hive Gateway vitest.config.ts).
      { find: /^graphql$/, replacement: 'graphql/index.js' },
    ],
  },
  ssr: {
    resolve: {
      // node resolves graphql 17 through `module-sync` to its esm build; vite must
      // pick the same build or there will be two graphql instances.
      conditions: ['module-sync', 'node', 'development|production'],
    },
  },
  test: {
    // Package-level Hive Gateway federation/stitch benches live under bench/
    // and exercise Mesh-owned packages (@graphql-tools/federation, delegate, …).
    name: 'bench',
    globals: true, // leftoverStack (e2e tenv) registers afterAll
    server: { deps: { inline } },
    // CI runs BENCH_DURATION=30s (+5s warmup) per cell. federation.bench now
    // compares 4 cells in one test (~140s wall), so keep headroom above that.
    hookTimeout: 120_000,
    testTimeout: 300_000,
    // Vitest 5: benchmark reporters/outputJson were removed; use top-level reporters.
    reporters: ['default', ['json', { outputFile: 'bench/results.json' }]],
    benchmark: {
      include: ['bench/**/*.bench.ts'],
    },
  },
});
