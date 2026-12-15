import { defineConfig } from 'vitest/config';
const inline = [/@graphql-mesh\/.*/, /@graphql-tools\/(?!utils(?:\/|$)|executor(?:\/|$)).*/, /@omnigraph\/.*/, /@apollo\/.*/, /@graphql-hive\/.*/];
export default defineConfig({
  resolve: { alias: [{ find: /^graphql$/, replacement: 'graphql/index.js' }] },
  ssr: { resolve: { conditions: ['module-sync', 'node', 'development|production'] } },
  test: {
    name: 'qp-ab',
    globals: true,
    include: ['bench/federation/qp-ab-rewrite.bench.ts'],
    server: { deps: { inline } },
    hookTimeout: 120_000,
    testTimeout: 600_000,
  },
});
