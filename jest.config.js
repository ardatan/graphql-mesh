const { resolve } = require('path');
const { pathsToModuleNameMapper } = require('ts-jest');
const JSON5 = require('json5');
const CI = !!process.env.CI;
const { readFileSync } = require('fs');
const { platform } = require('os');
const getJestResources = require('./calc-jest-resources');

const ROOT_DIR = __dirname;
const TSCONFIG = resolve(ROOT_DIR, 'tsconfig.json');
const tsconfigStr = readFileSync(TSCONFIG, 'utf8');
const tsconfig = JSON5.parse(tsconfigStr);

process.env.LC_ALL = 'en_US.UTF-8';

const platformName = platform();
const isLinux = platformName === 'linux';
const isWindows = platformName === 'win32';

const BASE_TEST_MATCH = [
  '**/__tests__/**/*.[jt]s?(x)',
  '**/?(*.)+(spec|test).[jt]s?(x)',
  // Bun-native suites (`*.bun.test.ts`) run with `bun test`, not Jest/Node.
  '!**/*.bun.test.ts',
  // Exclude Hive Gateway package benches / fixtures; keep sticky gate unit tests.
  '!**/bench/**',
  '**/bench/sticky/**/?(*.)+(spec|test).[jt]s?(x)',
  '!**/*.bench.ts',
];

const LEAK_EXCLUSIONS = [
  // Imports grafast / @dataplan/pg (process-lifetime handles).
  '!**/packages/transports/sql/test/pg-registry.test.ts',
  '!**/packages/transports/sql/test/pg-plans.test.ts',
  // Large compose suites retain Apollo/federation process-lifetime handles.
  '!**/packages/fusion/composition/tests/mesh-join-supergraph.test.ts',
  '!**/packages/fusion/composition/tests/connectors.spec.ts',
  // Native @graphql-hive/router-query-planner leaves a CustomGC open handle.
  '!**/packages/federation/tests/backbone/fold-gates.test.ts',
  '!**/packages/federation/tests/backbone/planning-quality.test.ts',
  '!**/packages/federation/tests/backbone/planning-runtime.test.ts',
  // Backbone fold-reuse retains process-lifetime handles under detectLeaks.
  '!**/packages/stitch/tests/backbone/fold-reuse.test.ts',
  // Federation optimizations suite retains process-lifetime handles under detectLeaks (gql16 CI).
  '!**/packages/federation/tests/optimizations.test.ts',
  // createRequest stubs retain process-lifetime handles under detectLeaks (gql17 CI).
  '!**/packages/delegate/tests/createRequest.test.ts',
  // ioredis-mock + fengari luaopen_io leaves a process-lifetime PIPEWRAP after EVAL.
  '!**/packages/plugins/rate-limit/tests/consume-redis.spec.ts',
  // Compares results, which the unit projects already do, and loads the native Router planner.
  '!**/packages/federation/tests/random-query/**',
];

const E2E_TEST_PATTERN = '**/e2e/**/?(*.)+(spec|test).[jt]s?(x)';

// Jest keeps a path unless a negated glob matches it, but a later positive glob
// re-includes it, so the order of the entries below is significant: base globs,
// then leak exclusions, then the scope globs.
const UNIT_SCOPE = [
  '!**/examples/**',
  '!**/packages/**/__integration_tests__/**',
  '!**/packages/plugins/newrelic/tests/**',
  `!${E2E_TEST_PATTERN}`,
];

const INTEGRATION_SCOPE = [
  '!**/packages/**',
  '**/packages/**/__integration_tests__/**',
  '**/packages/plugins/newrelic/tests/**',
  // Stitching examples run in the dedicated serial project (fixed demo ports).
  '!**/examples/stitching/**',
  `!${E2E_TEST_PATTERN}`,
];

const STITCHING_EXAMPLES_TEST_MATCH = [
  '**/examples/stitching/**/?(*.)+(spec|test).[jt]s?(x)',
  // Bun-native suites (`*.bun.test.ts`) run with `bun test`, not Jest/Node.
  '!**/*.bun.test.ts',
];

function hasRubyBundler() {
  try {
    require('child_process').execSync('ruby -v', { stdio: 'ignore' });
    require('child_process').execSync('bundle -v', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

if (!process.env.CI && !hasRubyBundler()) {
  // Keep the original Ruby test file untouched; skip locally when toolchain is missing.
  // CI installs Ruby and must run the suite (fail if gems/services cannot start).
  STITCHING_EXAMPLES_TEST_MATCH.push('!**/examples/stitching/subservice-languages/ruby/**');
  // eslint-disable-next-line no-console
  console.warn(
    '[jest] Skipping examples/stitching/subservice-languages/ruby (ruby/bundler not found). Install Ruby + Bundler to run it locally.',
  );
}

const E2E_TEST_MATCH = [E2E_TEST_PATTERN];

if (process.env.CI && !isLinux) {
  // TODO: containers are not starting on non-linux environments
  E2E_TEST_MATCH.push(
    '!**/e2e/auto-type-merging/**',
    '!**/e2e/neo4j-example/**',
    '!**/e2e/soap-demo/**',
    '!**/e2e/mysql-employees/**',
    '!**/e2e/opentelemetry/**',
  );
  if (isWindows) {
    E2E_TEST_MATCH.push('!**/e2e/tsconfig-paths/**', '!**/e2e/cjs-project/**');
  }
}

const ESM_PACKAGES = [
  '@neo4j/cypher-builder',
  '@graphql-codegen/typescript/node_modules/auto-bind',
  '@graphql-codegen/typescript-generic-sdk/node_modules/@graphql-codegen/visitor-plugin-common/node_modules/auto-bind',
  '@graphql-codegen/visitor-plugin-common/node_modules/auto-bind',
  'auto-bind',
  'commander',
  '@commander-js/extra-typings',
  // executor-http (moved from Gateway) depends on ESM-only extract-files@14
  'extract-files',
  'is-plain-obj',
  // multipart e2es (defer/stream ports from Gateway)
  'meros',
  // stitch reproductions suite
  'array-shuffle',
  // ESM-only url-join@6
  'url-join',
  // ESM-only open@11 and its ESM transitive dependencies
  'open',
  'default-browser',
  'bundle-name',
  'run-applescript',
  'default-browser-id',
  'define-lazy-prop',
  'is-in-ssh',
  'is-inside-container',
  'is-docker',
  'powershell-utils',
  'wsl-utils',
  'is-wsl',
  // ESM-only yargs@18 and its ESM transitive dependencies
  'yargs',
  'cliui',
  'string-width',
  'strip-ansi',
  'ansi-regex',
  'get-east-asian-width',
  'wrap-ansi',
  'ansi-styles',
  'yargs-parser',
  // @apollo/server@6 is ESM-only (no CJS dual build)
  '@apollo/server',
  // rate-limit window parser (ESM-only from v2)
  'parse-duration',
  // loads the native planner through `import()`, which Jest rejects unless Babel rewrites it
  '@graphql-hive/router-runtime',
];

const { maxWorkers, workerIdleMemoryLimit } = getJestResources();

console.log(`Max Workers: ${maxWorkers}, Worker Idle Memory Limit: ${workerIdleMemoryLimit}`);

const sharedProjectConfig = {
  prettierPath: null, // not supported before Jest v30 https://github.com/jestjs/jest/issues/14305
  testEnvironment: 'node',
  rootDir: ROOT_DIR,
  restoreMocks: true,
  modulePathIgnorePatterns: ['dist', 'fixtures', '.bob'],
  moduleNameMapper: {
    '@graphql-mesh/cross-helpers': '<rootDir>/packages/cross-helpers/node.js',
    // Packages still published outside this repo (Gateway plugins)
    '@graphql-mesh/hmac-upstream-signature':
      '<rootDir>/node_modules/@graphql-mesh/hmac-upstream-signature/dist/index.cjs',
    '@graphql-mesh/opentelemetry':
      '<rootDir>/node_modules/@graphql-mesh/opentelemetry/dist/index.cjs',
    '@graphql-mesh/plugin-prometheus':
      '<rootDir>/node_modules/@graphql-mesh/prometheus/dist/index.cjs',
    '@graphql-mesh/plugin-jwt-auth':
      '<rootDir>/node_modules/@graphql-mesh/plugin-jwt-auth/dist/index.cjs',
    // Hive audit package is dual-published; Jest needs the CJS entry (ESM pulls fets).
    '@graphql-hive/federation-gateway-audit':
      '<rootDir>/node_modules/@graphql-hive/federation-gateway-audit/dist/index.cjs',
    // The ESM entry goes through Babel (see ESM_PACKAGES); the `.cjs` one does not.
    '^@graphql-hive/router-runtime$':
      '<rootDir>/node_modules/@graphql-hive/router-runtime/dist/index.js',

    '^graphql$': '<rootDir>/node_modules/graphql/index.js',
    '^lru-cache$': '<rootDir>/node_modules/lru-cache/dist/commonjs/index.js',
    ...pathsToModuleNameMapper(tsconfig.compilerOptions.paths, {
      prefix: `${ROOT_DIR}/`,
      useESM: true,
    }),
    // Override tsconfig type stubs so Jest loads real packages at runtime.
    '^grafast$': '<rootDir>/node_modules/grafast/dist/index.js',
    '^@dataplan/pg$': '<rootDir>/node_modules/@dataplan/pg/dist/index.js',
    '^@dataplan/pg/adaptors/pg$': '<rootDir>/node_modules/@dataplan/pg/dist/adaptors/pg.js',
  },
  cacheDirectory: resolve(ROOT_DIR, `${CI ? '' : 'node_modules/'}.cache/jest`),
  extensionsToTreatAsEsm: ['.ts'],
  transform: {
    '^.+\\.m?(t|j)s?$': 'babel-jest',
  },
  transformIgnorePatterns: [`node_modules/(?!(${ESM_PACKAGES.join('|')})/)`],
  resolver: 'bob-the-bundler/jest-resolver',
  // One snap file for GraphQL 16+17: canonicalize printSchema* cosmetics.
  snapshotSerializers: ['<rootDir>/jest.sdl-snapshot-serializer.cjs'],
  setupFilesAfterEnv: ['<rootDir>/setup-jest.js'],
};

const projects = {
  unit: {
    ...sharedProjectConfig,
    setupFilesAfterEnv: [
      ...sharedProjectConfig.setupFilesAfterEnv,
      '<rootDir>/setup-jest-unit-quiet-logs.js',
    ],
    testMatch: [...BASE_TEST_MATCH, ...UNIT_SCOPE],
  },
  'unit-leak': {
    ...sharedProjectConfig,
    setupFilesAfterEnv: [
      ...sharedProjectConfig.setupFilesAfterEnv,
      '<rootDir>/setup-jest-unit-quiet-logs.js',
    ],
    testMatch: [...BASE_TEST_MATCH, ...LEAK_EXCLUSIONS, ...UNIT_SCOPE],
  },
  integration: {
    ...sharedProjectConfig,
    testMatch: [...BASE_TEST_MATCH, ...INTEGRATION_SCOPE],
  },
  // Serial like upstream `jest --runInBand`: demos hardcode localhost 4001+.
  // No Mesh SDL snapshot serializer — keep upstream example snaps byte-identical.
  'integration-stitching': {
    ...sharedProjectConfig,
    maxWorkers: 1,
    snapshotSerializers: [],
    testMatch: STITCHING_EXAMPLES_TEST_MATCH,
  },
  e2e: {
    ...sharedProjectConfig,
    testMatch: E2E_TEST_MATCH,
  },
};

// GraphQL version variants. `graphql-v16` / `graphql-v17` are root devDependency aliases
// (`npm:graphql@...`), so both versions are installed side by side and a project can
// pick one through moduleNameMapper without `yarn match-graphql` + reinstall.
// Variants share the snapshot files with the plain projects: the SDL snapshot serializer
// canonicalizes the version specific output.
const GRAPHQL_VARIANT_PROJECTS = ['unit', 'unit-leak', 'integration', 'integration-stitching'];
const GRAPHQL_VERSIONS = ['16', '17'];

for (const baseName of GRAPHQL_VARIANT_PROJECTS) {
  for (const version of GRAPHQL_VERSIONS) {
    const base = projects[baseName];
    const graphqlDir = `<rootDir>/node_modules/graphql-v${version}`;
    projects[`${baseName}-gql${version}`] = {
      ...base,
      moduleNameMapper: {
        ...base.moduleNameMapper,
        '^graphql$': `${graphqlDir}/index.js`,
        '^graphql/(.*)$': `${graphqlDir}/$1`,
      },
    };
  }
}

// The project name doubles as its displayName so `--selectProjects unit-gql16` works.
for (const [name, project] of Object.entries(projects)) {
  project.displayName = name;
}

// The legacy env vars used by the `test*` scripts and CI pick which project runs.
// GRAPHQL_VERSION=16|17 runs that project against the matching graphql alias instead of
// the root `graphql`; JEST_ALL_PROJECTS=1 exposes every project for `--selectProjects`.
function withGraphqlVersion(name) {
  const graphqlVersion = process.env.GRAPHQL_VERSION;
  if (!graphqlVersion) {
    return name;
  }
  if (!GRAPHQL_VERSIONS.includes(graphqlVersion)) {
    throw new Error(
      `GRAPHQL_VERSION must be one of ${GRAPHQL_VERSIONS.join(', ')}, got "${graphqlVersion}"`,
    );
  }
  return `${name}-gql${graphqlVersion}`;
}

function selectDefaultProjects() {
  if (process.env.E2E_TEST) {
    return ['e2e'];
  }
  if (process.env.INTEGRATION_TEST && process.env.LEAK_TEST) {
    throw new Error('integration-leak is no longer supported; run integration or leak separately');
  }
  if (process.env.INTEGRATION_STITCHING_TEST) {
    // Separate from INTEGRATION_TEST: both suites hardcode localhost 4001+ in places,
    // and Jest runs multi-project suites in parallel (port collisions in CI).
    return [withGraphqlVersion('integration-stitching')];
  }
  if (process.env.INTEGRATION_TEST) {
    return [withGraphqlVersion('integration')];
  }
  if (process.env.LEAK_TEST) {
    return [withGraphqlVersion('unit-leak')];
  }
  return [withGraphqlVersion('unit')];
}

const selectedProjects = process.env.JEST_ALL_PROJECTS
  ? Object.keys(projects)
  : selectDefaultProjects();

/** @type {import('jest').Config} */
module.exports = {
  rootDir: ROOT_DIR,
  reporters: ['default'],
  verbose: !!process.env.DEBUG,
  collectCoverage: false,
  projects: selectedProjects.map(name => projects[name]),
  maxWorkers,
  workerIdleMemoryLimit,
};
