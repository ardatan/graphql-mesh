import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'graphql';
import { validateSDL } from 'graphql/validation/validate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const composeFile = join(__dirname, 'docker-compose.yml');
const require = createRequire(import.meta.url);

const HIVE_SERVER_PORT = process.env.HIVE_SERVER_PORT || '18082';
const MESH_EXT_COMP_PORT = process.env.MESH_EXT_COMP_PORT || '13069';
const HIVE_BASE = `http://127.0.0.1:${HIVE_SERVER_PORT}`;
const EXT_COMP_HOST_URL = `http://127.0.0.1:${MESH_EXT_COMP_PORT}`;
const EXT_COMP_INTERNAL_URL = 'http://mesh-external-composition:3069/compose';
const EXT_COMP_SECRET = process.env.EXTERNAL_COMPOSITION_SECRET || 'e2e-shared-secret-mesh-hive';
const IMAGE_NAME =
  process.env.MESH_EXTERNAL_COMPOSITION_IMAGE || 'mesh-hive-external-composition:e2e';
const DOCKER_BIN = process.env.DOCKER_BIN || 'docker';

const composeEnv = {
  ...process.env,
  HIVE_SERVER_PORT,
  MESH_EXT_COMP_PORT,
  EXTERNAL_COMPOSITION_SECRET: EXT_COMP_SECRET,
  MESH_EXTERNAL_COMPOSITION_IMAGE: IMAGE_NAME,
};

const t0 = Date.now();
function logStep(message) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s] ${message}`);
}

function runCommand(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: repoRoot,
    env: composeEnv,
    stdio: 'inherit',
    ...opts,
  });
}

function resolveHiveCliEntry() {
  const pkgJsonPath = require.resolve('@graphql-hive/cli/package.json');
  const pkgJson = require(pkgJsonPath);
  const binRel = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.hive;
  assert.ok(binRel, 'Could not resolve hive binary from @graphql-hive/cli');
  return resolve(dirname(pkgJsonPath), binRel);
}

const USERS_CONNECTORS_SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
    @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
    @source(name: "usersApi", http: { baseURL: "https://users.example.com" })

  type Query {
    user(id: ID!): User
      @connect(
        source: "usersApi"
        http: { GET: "/users/{$args.id}" }
        selection: "id name"
        entity: true
      )
  }

  type User @key(fields: "id") {
    id: ID!
    name: String
  }
`;

const REVIEWS_FEDERATION_SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key", "@external"])

  extend type User @key(fields: "id") {
    id: ID! @external
    reviews: [Review!]!
  }

  type Review {
    id: ID!
    body: String!
  }
`;

const INVENTORY_GRPC_MESH_SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key", "@composeDirective"])
    @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
    @link(url: "https://specs.graphql-mesh.dev/protobuf/v0.1", import: ["@protobuf__rpc"])
    @composeDirective(name: "@protobuf__rpc")
    @transport(subgraph: "inventory", kind: "protobuf", location: "dns:///inventory.internal:50051")

  scalar TransportOptions
  directive @transport(
    subgraph: String!
    kind: String!
    location: String
    headers: [[String]]
    options: TransportOptions
  ) repeatable on SCHEMA

  directive @protobuf__rpc(
    subgraph: String
    service: String!
    method: String!
  ) repeatable on FIELD_DEFINITION

  type Query {
    stock(sku: ID!): StockItem
      @protobuf__rpc(subgraph: "inventory", service: "inventory.StockService", method: "GetStock")
  }

  type StockItem @key(fields: "sku") {
    sku: ID!
    quantity: Int!
  }
`;

const tmpDir = mkdtempSync(join(tmpdir(), 'hive-ext-comp-e2e-'));
let stackStarted = false;

try {
  if (process.env.SKIP_BUILD !== '1') {
    logStep('Bundling @graphql-mesh/hive-external-composition...');
    runCommand('yarn', ['workspace', '@graphql-mesh/hive-external-composition', 'bundle']);
  }

  if (process.env.SKIP_DOCKER_BUILD !== '1') {
    logStep(`Building Docker image ${IMAGE_NAME}...`);
    runCommand(DOCKER_BIN, [
      'build',
      '-t',
      IMAGE_NAME,
      join(repoRoot, 'packages/hive-external-composition'),
    ]);
  }

  logStep('Starting minimal self-hosted Hive stack...');
  execFileSync(DOCKER_BIN, ['compose', '-f', composeFile, 'down', '-v', '--remove-orphans'], {
    cwd: repoRoot,
    env: composeEnv,
    stdio: 'ignore',
  });
  stackStarted = true;
  runCommand(DOCKER_BIN, ['compose', '-f', composeFile, 'up', '-d', '--wait']);
  logStep('Self-hosted Hive stack and mesh-external-composition are healthy');

  // Verify direct negative HMAC checks against the running container
  const sampleBody = JSON.stringify([
    { name: 'users', url: 'https://users.example.com', sdl: USERS_CONNECTORS_SDL },
  ]);
  const missingSigRes = await fetch(`${EXT_COMP_HOST_URL}/compose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: sampleBody,
  });
  assert.equal(missingSigRes.status, 401, 'expected 401 for missing signature header');

  const badSigRes = await fetch(`${EXT_COMP_HOST_URL}/compose`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hive-signature-256': '0'.repeat(64),
    },
    body: sampleBody,
  });
  assert.equal(badSigRes.status, 401, 'expected 401 for invalid signature');
  assert.equal(await badSigRes.text(), 'ERR_INVALID_SIGNATURE');
  logStep('Direct negative HMAC checks passed (401 missing, 401 ERR_INVALID_SIGNATURE)');

  // 1. Non-interactive signup via HTTP (no UI, no DB seed)
  const email = `e2e-${Date.now()}@example.com`;
  const signupRes = await fetch(`${HIVE_BASE}/auth-api/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      formFields: [
        { id: 'email', value: email },
        { id: 'password', value: 'ILikeBigTurtlesAndICannotLie47!' },
      ],
    }),
  });
  const signupBody = await signupRes.json();
  assert.equal(signupBody.status, 'OK', `signup failed: ${JSON.stringify(signupBody)}`);
  const cookieHeader = signupRes.headers
    .getSetCookie()
    .map(c => c.split(';')[0])
    .join('; ');
  assert.ok(cookieHeader.includes('sAccessToken='), 'expected sAccessToken cookie from signup');
  logStep(`Signed up ${email}`);

  async function gql(query, variables = {}) {
    const res = await fetch(`${HIVE_BASE}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    assert.ok(!json.errors?.length, `GraphQL error: ${JSON.stringify(json.errors)}`);
    return json.data;
  }

  // 2. Create organization and Federation project (auto-creates default targets)
  const orgSlug = `mesh-e2e-${Date.now()}`;
  const orgData = await gql(
    `mutation ($slug: String!) {
      createOrganization(input: { slug: $slug }) {
        ok { createdOrganizationPayload { organization { id slug } } }
        error { message }
      }
    }`,
    { slug: orgSlug },
  );
  assert.equal(orgData.createOrganization.error, null);
  const org = orgData.createOrganization.ok.createdOrganizationPayload.organization;

  const projData = await gql(
    `mutation ($orgId: ID!) {
      createProject(input: { organization: { byId: $orgId }, slug: "mesh-fed", type: FEDERATION }) {
        ok {
          createdProject { id slug }
          createdTargets { id slug }
        }
        error { message }
      }
    }`,
    { orgId: org.id },
  );
  assert.equal(projData.createProject.error, null);
  const project = projData.createProject.ok.createdProject;
  const target =
    projData.createProject.ok.createdTargets.find(t => t.slug === 'production') ||
    projData.createProject.ok.createdTargets[0];
  assert.ok(target?.id, 'expected default target');
  logStep(`Created org=${org.slug} project=${project.slug} target=${target.slug}`);

  // 3. Negative HMAC check through Hive: configure wrong secret -> testExternalSchemaComposition must fail
  const wrongExtData = await gql(
    `mutation ($projectId: ID!, $endpoint: String!, $secret: String!) {
      updateSchemaComposition(input: {
        project: { byId: $projectId },
        method: { external: { endpoint: $endpoint, secret: $secret } }
      }) {
        ok { updatedProject { id } }
        error { message }
      }
    }`,
    {
      projectId: project.id,
      endpoint: EXT_COMP_INTERNAL_URL,
      secret: 'deliberately-wrong-secret',
    },
  );
  assert.equal(wrongExtData.updateSchemaComposition.error, null);

  const failedExtTest = await gql(
    `query ($orgSlug: String!, $projSlug: String!) {
      testExternalSchemaComposition(selector: { organizationSlug: $orgSlug, projectSlug: $projSlug }) {
        ok { id }
        error { message }
      }
    }`,
    { orgSlug: org.slug, projSlug: project.slug },
  );
  assert.equal(failedExtTest.testExternalSchemaComposition.ok, null);
  assert.match(
    failedExtTest.testExternalSchemaComposition.error?.message ?? '',
    /ERR_INVALID_SIGNATURE|signature is invalid/i,
    `expected invalid signature error from Hive, got: ${JSON.stringify(failedExtTest)}`,
  );
  logStep('End-to-end negative HMAC check through Hive passed (ERR_INVALID_SIGNATURE)');

  // 4. Configure matching secret -> testExternalSchemaComposition must pass
  const extData = await gql(
    `mutation ($projectId: ID!, $endpoint: String!, $secret: String!) {
      updateSchemaComposition(input: {
        project: { byId: $projectId },
        method: { external: { endpoint: $endpoint, secret: $secret } }
      }) {
        ok { updatedProject { id externalSchemaComposition { endpoint } } }
        error { message }
      }
    }`,
    {
      projectId: project.id,
      endpoint: EXT_COMP_INTERNAL_URL,
      secret: EXT_COMP_SECRET,
    },
  );
  assert.equal(extData.updateSchemaComposition.error, null);
  assert.equal(
    extData.updateSchemaComposition.ok.updatedProject.externalSchemaComposition.endpoint,
    EXT_COMP_INTERNAL_URL,
  );

  const okExtTest = await gql(
    `query ($orgSlug: String!, $projSlug: String!) {
      testExternalSchemaComposition(selector: { organizationSlug: $orgSlug, projectSlug: $projSlug }) {
        ok { id }
        error { message }
      }
    }`,
    { orgSlug: org.slug, projSlug: project.slug },
  );
  assert.equal(
    okExtTest.testExternalSchemaComposition.error,
    null,
    `testExternalSchemaComposition failed: ${JSON.stringify(okExtTest)}`,
  );
  logStep('End-to-end positive HMAC check through Hive passed');

  // 5. Create registry token (for Hive CLI) and CDN token (for artifact fetch)
  const tokenData = await gql(
    `mutation ($orgSlug: String!, $projSlug: String!, $targetSlug: String!) {
      createToken(input: {
        organizationSlug: $orgSlug,
        projectSlug: $projSlug,
        targetSlug: $targetSlug,
        name: "e2e-cli",
        organizationScopes: [],
        projectScopes: [],
        targetScopes: [REGISTRY_READ, REGISTRY_WRITE]
      }) {
        ok { secret }
        error { message }
      }
    }`,
    { orgSlug: org.slug, projSlug: project.slug, targetSlug: target.slug },
  );
  assert.equal(tokenData.createToken.error, null);
  const registryToken = tokenData.createToken.ok.secret;

  const cdnData = await gql(
    `mutation ($targetId: ID!) {
      createCdnAccessToken(input: { target: { byId: $targetId }, alias: "e2e-cdn" }) {
        ok { secretAccessToken cdnUrl }
        error { message }
      }
    }`,
    { targetId: target.id },
  );
  assert.equal(cdnData.createCdnAccessToken.error, null);
  const { secretAccessToken: cdnToken, cdnUrl } = cdnData.createCdnAccessToken.ok;
  logStep(`Created registry and CDN tokens (cdnUrl=${cdnUrl})`);

  // 6. Publish all 3 subgraphs with local @graphql-hive/cli
  const hiveCliBin = resolveHiveCliEntry();
  const usersFile = join(tmpDir, 'users.graphql');
  const reviewsFile = join(tmpDir, 'reviews.graphql');
  const inventoryFile = join(tmpDir, 'inventory.graphql');
  writeFileSync(usersFile, USERS_CONNECTORS_SDL);
  writeFileSync(reviewsFile, REVIEWS_FEDERATION_SDL);
  writeFileSync(inventoryFile, INVENTORY_GRPC_MESH_SDL);

  function hivePublish(service, url, file) {
    const tPub = Date.now();
    execFileSync(
      process.execPath,
      [
        hiveCliBin,
        'schema:publish',
        '--registry.endpoint',
        `${HIVE_BASE}/graphql`,
        '--registry.accessToken',
        registryToken,
        '--service',
        service,
        '--url',
        url,
        '--author',
        'e2e',
        '--commit',
        `e2e-${service}`,
        file,
      ],
      { cwd: repoRoot, env: composeEnv, stdio: 'inherit' },
    );
    logStep(
      `Published subgraph "${service}" via @graphql-hive/cli in ${((Date.now() - tPub) / 1000).toFixed(2)}s`,
    );
  }

  hivePublish('users', 'https://users.example.com', usersFile);
  hivePublish('reviews', 'https://reviews.example.com/graphql', reviewsFile);
  hivePublish('inventory', 'dns:///inventory.internal:50051', inventoryFile);

  // 7. Fetch supergraph and public SDL from Hive CDN API and assert contents
  const sgRes = await fetch(`${cdnUrl}/supergraph`, {
    headers: { 'x-hive-cdn-key': cdnToken },
  });
  assert.equal(sgRes.status, 200, `CDN /supergraph returned ${sgRes.status}`);
  const supergraph = await sgRes.text();

  const sdlRes = await fetch(`${cdnUrl}/sdl`, {
    headers: { 'x-hive-cdn-key': cdnToken },
  });
  assert.equal(sdlRes.status, 200, `CDN /sdl returned ${sdlRes.status}`);
  const publicSdl = await sdlRes.text();
  logStep(
    `Fetched CDN /supergraph (${supergraph.length} bytes) and /sdl (${publicSdl.length} bytes)`,
  );

  // Join graph entries per subgraph
  assert.ok(
    supergraph.includes('@join__graph(name: "users", url: "https://users.example.com")'),
    'supergraph missing users join__graph',
  );
  assert.ok(
    supergraph.includes(
      '@join__graph(name: "reviews", url: "https://reviews.example.com/graphql")',
    ),
    'supergraph missing reviews join__graph',
  );
  assert.ok(
    supergraph.includes('@join__graph(name: "inventory", url: "dns:///inventory.internal:50051")'),
    'supergraph missing inventory join__graph',
  );

  // Connectors directives preserved in supergraph
  assert.ok(
    supergraph.includes('https://specs.apollo.dev/connect/v0.4'),
    'supergraph missing connect/v0.4 link',
  );
  assert.ok(
    supergraph.includes('name: "source"') &&
      supergraph.includes('baseURL: "https://users.example.com"'),
    'supergraph missing Connectors join__directive source metadata',
  );
  assert.ok(
    supergraph.includes('name: "connect"') && supergraph.includes('/users/{$args.id}'),
    'supergraph missing Connectors join__directive connect metadata',
  );

  // Mesh gRPC transport metadata preserved in supergraph
  assert.ok(
    supergraph.includes('https://specs.graphql-mesh.dev/core/v0.1'),
    'supergraph missing Mesh core/v0.1 link',
  );
  assert.ok(
    supergraph.includes('name: "transport"') &&
      supergraph.includes('kind: "protobuf"') &&
      supergraph.includes('dns:///inventory.internal:50051'),
    'supergraph missing Mesh protobuf transport metadata',
  );
  assert.ok(
    supergraph.includes('name: "protobuf__rpc"') && supergraph.includes('inventory.StockService'),
    'supergraph missing Mesh protobuf__rpc metadata',
  );

  // Public SDL is valid GraphQL with all 3 subgraphs' public fields and zero internal leaks
  const sdlErrors = validateSDL(parse(publicSdl));
  assert.deepEqual(
    sdlErrors,
    [],
    `public SDL failed validateSDL: ${sdlErrors.map(e => e.message).join('; ')}`,
  );
  assert.ok(publicSdl.includes('user(id: ID!): User'), 'public SDL missing Query.user');
  assert.ok(publicSdl.includes('reviews: [Review!]!'), 'public SDL missing User.reviews');
  assert.ok(publicSdl.includes('stock(sku: ID!): StockItem'), 'public SDL missing Query.stock');
  assert.ok(!publicSdl.includes('@join__'), 'public SDL leaked @join__');
  assert.ok(!publicSdl.includes('@connect'), 'public SDL leaked @connect');
  assert.ok(!publicSdl.includes('@source'), 'public SDL leaked @source');
  assert.ok(!publicSdl.includes('@transport'), 'public SDL leaked @transport');
  assert.ok(!publicSdl.includes('TransportOptions'), 'public SDL leaked TransportOptions');
  assert.ok(!publicSdl.includes('@protobuf__rpc'), 'public SDL leaked @protobuf__rpc');

  logStep('All self-hosted Hive e2e assertions passed.');
} catch (error) {
  if (stackStarted) {
    try {
      console.error('--- Docker Compose logs (tail) ---');
      execFileSync(
        DOCKER_BIN,
        [
          'compose',
          '-f',
          composeFile,
          'logs',
          '--tail=40',
          'server',
          'schema',
          'mesh-external-composition',
        ],
        { cwd: repoRoot, env: composeEnv, stdio: 'inherit' },
      );
    } catch {}
  }
  throw error;
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
  if (stackStarted) {
    try {
      execFileSync(DOCKER_BIN, ['compose', '-f', composeFile, 'down', '-v', '--remove-orphans'], {
        cwd: repoRoot,
        env: composeEnv,
        stdio: 'ignore',
      });
    } catch {}
  }
}
