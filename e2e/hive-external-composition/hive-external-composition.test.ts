import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'graphql';
import { validateSDL } from 'graphql/validation/validate.js';
import { createTenv, type Container } from '@e2e/tenv';

jest.setTimeout(240_000);

const BUNDLE_TIMEOUT_MS = 60_000;
const DOCKER_BUILD_TIMEOUT_MS = 120_000;
const PUBLISH_TIMEOUT_MS = 30_000;

const { container, serve, fs: tenvFs } = createTenv(__dirname);
const repoRoot = resolve(__dirname, '../..');

const HOST_GATEWAY = 'host.docker.internal';
const EXTRA_HOSTS = ['host.docker.internal:host-gateway'];
const EXT_COMP_SECRET = 'e2e-shared-secret-mesh-hive';
const MESH_EXT_COMP_IMAGE = 'mesh-hive-external-composition:e2e';

const SUPERTOKENS_REFRESH_TOKEN_KEY =
  '1000:15e5968d52a9a48921c1c63d88145441a8099b4a44248809a5e1e733411b3eeb80d87a6e10d3390468c222f6a91fef3427f8afc8b91ea1820ab10c7dfd54a268:39f72164821e08edd6ace99f3bd4e387f45fa4221fe3cd80ecfee614850bc5d647ac2fddc14462a00647fff78c22e8d01bc306a91294f5b889a90ba891bf0aa0';
const SUPERTOKENS_ACCESS_TOKEN_KEY =
  's-aaa5da0d-8678-46ef-b56d-9cd19e1cdb5b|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';

const requireFromHere = createRequire(__filename);

function resolveHiveCliBin(): string {
  const pkgJsonPath = requireFromHere.resolve('@graphql-hive/cli/package.json');
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  const binRel = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.hive;
  if (!binRel) {
    throw new Error('Could not resolve hive binary from @graphql-hive/cli');
  }
  return resolve(dirname(pkgJsonPath), binRel);
}

function startMockHttpServer(handler: RequestListener): Promise<{ server: Server; port: number }> {
  return new Promise((_resolve, reject) => {
    const server = createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo;
      _resolve({ server, port: addr.port });
    });
  });
}

function stopHttpServer(server: Server | undefined): Promise<void> {
  if (!server) {
    return Promise.resolve();
  }
  server.closeAllConnections?.();
  return new Promise(_resolve => {
    server.close(() => _resolve());
  });
}

function buildUsersConnectorsSdl(usersBaseUrl: string): string {
  return /* GraphQL */ `
    extend schema
      @link(url: "https://specs.apollo.dev/federation/v2.14", import: ["@key"])
      @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
      @source(name: "usersApi", http: { baseURL: "${usersBaseUrl}" })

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
}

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
    selection: String!
  ) repeatable on FIELD_DEFINITION

  type Query {
    stock(sku: ID!): StockItem
      @protobuf__rpc(
        subgraph: "inventory"
        service: "inventory.StockService"
        method: "GetStock"
        selection: "sku: 1(string)\\nquantity: 2(int32)"
      )
  }

  type StockItem @key(fields: "sku") {
    sku: ID!
    quantity: Int!
  }
`;

describe('self-hosted Hive external composition e2e', () => {
  let hiveServer: Container;
  let extComp: Container;
  let usersMockServer: Server | undefined;
  let reviewsMockServer: Server | undefined;
  let usersBaseUrl = '';
  let reviewsGraphqlUrl = '';
  let usersRestHits = 0;
  let reviewsEntityHits = 0;

  beforeAll(async () => {
    // Build the standalone bundle and Docker image for @graphql-mesh/hive-external-composition.
    // Keep stdio piped so CI logs stay quiet; execFileSync still surfaces output on failure.
    execFileSync('yarn', ['workspace', '@graphql-mesh/hive-external-composition', 'bundle'], {
      cwd: repoRoot,
      stdio: 'pipe',
      timeout: BUNDLE_TIMEOUT_MS,
    });
    execFileSync(
      'docker',
      ['build', '-t', MESH_EXT_COMP_IMAGE, join(repoRoot, 'packages/hive-external-composition')],
      { cwd: repoRoot, stdio: 'pipe', timeout: DOCKER_BUILD_TIMEOUT_MS },
    );

    // Start mock REST (Connectors `users`) and Federation GraphQL (`reviews`) upstreams.
    const usersMock = await startMockHttpServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && pathname === '/users/u1') {
        usersRestHits++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'u1', name: 'Ada Lovelace' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
    });
    usersMockServer = usersMock.server;
    usersBaseUrl = `http://127.0.0.1:${usersMock.port}`;

    const reviewsMock = await startMockHttpServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const representations = payload.variables?.representations ?? [];
        reviewsEntityHits++;
        const entities = representations.map((rep: { __typename?: string; id: string }) => ({
          __typename: rep.__typename || 'User',
          id: rep.id,
          reviews:
            rep.id === 'u1' ? [{ id: 'r1', body: 'Composed via Mesh external composition' }] : [],
        }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { _entities: entities } }));
      });
    });
    reviewsMockServer = reviewsMock.server;
    reviewsGraphqlUrl = `http://127.0.0.1:${reviewsMock.port}/graphql`;

    // Start backing infrastructure and our external composition container in parallel.
    const [db, clickhouse, redis, s3, policy, meshExtComp] = await Promise.all([
      container({
        name: 'hive-db',
        // prettier-ignore
        image: 'postgres:16.4-alpine@sha256:5660c2cbfea50c7a9127d17dc4e48543eedd3d7a41a595a2dfa572471e37e64c',
        containerPort: 5432,
        env: {
          POSTGRES_DB: 'registry',
          POSTGRES_USER: 'postgres',
          POSTGRES_PASSWORD: 'postgres',
        },
        healthcheck: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -d registry -U postgres'],
      }),
      container({
        name: 'hive-clickhouse',
        // prettier-ignore
        image: 'clickhouse/clickhouse-server:26.3.12.3-alpine@sha256:c246f5c07d647c5b4f50e99609d1fe3a79e58880ef28c2043edc4bb55762a65d',
        containerPort: 8123,
        env: {
          CLICKHOUSE_USER: 'clickhouse',
          CLICKHOUSE_PASSWORD: 'clickhousepass',
        },
        healthcheck: ['CMD', 'wget', '--spider', '-q', 'http://127.0.0.1:8123/ping'],
      }),
      container({
        name: 'hive-redis',
        // prettier-ignore
        image: 'redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe',
        containerPort: 6379,
        cmd: ['redis-server', '--requirepass', 'redispass'],
        healthcheck: ['CMD', 'redis-cli', '-a', 'redispass', 'ping'],
      }),
      container({
        name: 'hive-s3',
        // prettier-ignore
        image: 'ghcr.io/versity/versitygw:v1.8.0@sha256:30292fc2eeacc67a36993b01f7a7a5e3361a19cced0e80c1d71cfa2a4b0a2499',
        containerPort: 9000,
        entrypoint: ['/bin/sh', '-c'],
        cmd: [
          'mkdir -p /data/artifacts /data/audit-logs /metadata && exec /usr/local/bin/versitygw --port :9000 --webui :9001 --webui-no-tls --region us-east-1 --health /minio/health/live --disable-acl posix --sidecar /metadata /data',
        ],
        env: {
          ROOT_ACCESS_KEY: 'minioadmin',
          ROOT_SECRET_KEY: 'minioadmin',
        },
        healthcheck: [
          'CMD',
          'wget',
          '-q',
          '-O',
          '/dev/null',
          'http://127.0.0.1:9000/minio/health/live',
        ],
      }),
      container({
        name: 'hive-policy',
        // prettier-ignore
        image: 'ghcr.io/graphql-hive/policy@sha256:b6a7d64b7638aa3484b3d85f8a03e0f72b2ee0c99bd083fb51c8ceb000fec085',
        containerPort: 3012,
        env: {
          NODE_ENV: 'production',
          PORT: 3012,
          LOG_LEVEL: 'warn',
        },
        healthcheck: ['CMD', 'wget', '--spider', '-q', 'http://127.0.0.1:3012/_readiness'],
      }),
      container({
        name: 'mesh-external-composition',
        image: MESH_EXT_COMP_IMAGE,
        containerPort: 3069,
        env: {
          SECRET: EXT_COMP_SECRET,
          PORT: 3069,
        },
        healthcheck: [
          'CMD',
          'node',
          '-e',
          "fetch('http://127.0.0.1:3069/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
        ],
      }),
    ]);
    extComp = meshExtComp;

    // Run one-shot Hive migrations and start Hive schema service in parallel.
    const [, schema] = await Promise.all([
      container({
        name: 'hive-migrations',
        // prettier-ignore
        image: 'ghcr.io/graphql-hive/storage@sha256:c4c8a6890db6419519116587faeced1f0846c8e5f0fd4cb4e3a4cb159ac973e0',
        containerPort: 0,
        waitForExit: true,
        extraHosts: EXTRA_HOSTS,
        env: {
          MIGRATOR: 'up',
          CLICKHOUSE_MIGRATOR: 'up',
          POSTGRES_HOST: HOST_GATEWAY,
          POSTGRES_PORT: db.port,
          POSTGRES_DB: 'registry',
          POSTGRES_USER: 'postgres',
          POSTGRES_PASSWORD: 'postgres',
          REDIS_HOST: HOST_GATEWAY,
          REDIS_PORT: redis.port,
          REDIS_PASSWORD: 'redispass',
          CLICKHOUSE_PROTOCOL: 'http',
          CLICKHOUSE_HOST: HOST_GATEWAY,
          CLICKHOUSE_PORT: clickhouse.port,
          CLICKHOUSE_USERNAME: 'clickhouse',
          CLICKHOUSE_PASSWORD: 'clickhousepass',
          TS_NODE_TRANSPILE_ONLY: 'true',
          LOG_LEVEL: 'warn',
        },
        healthcheck: [],
      }),
      container({
        name: 'hive-schema',
        // prettier-ignore
        image: 'ghcr.io/graphql-hive/schema@sha256:fddb89011f44b496182183810aebe22f1cd5f1f955295f6d6805d9d1daa12d51',
        containerPort: 3002,
        extraHosts: EXTRA_HOSTS,
        env: {
          NODE_ENV: 'production',
          PORT: 3002,
          REDIS_HOST: HOST_GATEWAY,
          REDIS_PORT: redis.port,
          REDIS_PASSWORD: 'redispass',
          ENCRYPTION_SECRET: 'wowverysecuremuchsecret',
          LOG_LEVEL: 'info',
        },
        healthcheck: ['CMD', 'wget', '--spider', '-q', 'http://127.0.0.1:3002/_readiness'],
      }),
    ]);

    // Allocate an explicit host port for Hive server so CDN_API_BASE_URL matches the bound port.
    const { server: probeServer, port: hiveServerPort } = await startMockHttpServer((_req, res) =>
      res.end(),
    );
    await stopHttpServer(probeServer);

    hiveServer = await container({
      name: 'hive-server',
      // prettier-ignore
      image: 'ghcr.io/graphql-hive/server@sha256:5f12e607de1d39f8dc6ac8ce00d6a6fa68d45fc34fdc516b278009f1a6367fbb',
      containerPort: 3001,
      hostPort: hiveServerPort,
      extraHosts: EXTRA_HOSTS,
      env: {
        NODE_ENV: 'production',
        POSTGRES_HOST: HOST_GATEWAY,
        POSTGRES_PORT: db.port,
        POSTGRES_DB: 'registry',
        POSTGRES_USER: 'postgres',
        POSTGRES_PASSWORD: 'postgres',
        CLICKHOUSE_PROTOCOL: 'http',
        CLICKHOUSE_HOST: HOST_GATEWAY,
        CLICKHOUSE_PORT: clickhouse.port,
        CLICKHOUSE_USERNAME: 'clickhouse',
        CLICKHOUSE_PASSWORD: 'clickhousepass',
        REDIS_HOST: HOST_GATEWAY,
        REDIS_PORT: redis.port,
        REDIS_PASSWORD: 'redispass',
        SCHEMA_ENDPOINT: `http://${HOST_GATEWAY}:${schema.port}`,
        SCHEMA_POLICY_ENDPOINT: `http://${HOST_GATEWAY}:${policy.port}`,
        ENCRYPTION_SECRET: 'wowverysecuremuchsecret',
        WEB_APP_URL: `http://127.0.0.1:${hiveServerPort}`,
        PORT: 3001,
        S3_ENDPOINT: `http://${HOST_GATEWAY}:${s3.port}`,
        S3_ACCESS_KEY_ID: 'minioadmin',
        S3_SECRET_ACCESS_KEY: 'minioadmin',
        S3_BUCKET_NAME: 'artifacts',
        S3_AUDIT_LOG_ENDPOINT: `http://${HOST_GATEWAY}:${s3.port}`,
        S3_AUDIT_LOG_ACCESS_KEY_ID: 'minioadmin',
        S3_AUDIT_LOG_SECRET_ACCESS_KEY: 'minioadmin',
        S3_AUDIT_LOG_BUCKET_NAME: 'audit-logs',
        CDN_AUTH_PRIVATE_KEY: '6b4721a99bd2ef6c00ce4328f34d95d7',
        CDN_API: '1',
        CDN_API_BASE_URL: `http://127.0.0.1:${hiveServerPort}`,
        LOG_LEVEL: 'info',
        AUTH_ORGANIZATION_OIDC: '0',
        AUTH_REQUIRE_EMAIL_VERIFICATION: '0',
        GRAPHQL_PUBLIC_ORIGIN: `http://127.0.0.1:${hiveServerPort}`,
        SUPERTOKENS_RATE_LIMIT: '0',
        SUPERTOKENS_REFRESH_TOKEN_KEY,
        SUPERTOKENS_ACCESS_TOKEN_KEY,
      },
      healthcheck: ['CMD', 'wget', '--spider', '-q', 'http://127.0.0.1:3001/_readiness'],
    });
  });

  afterAll(async () => {
    await stopHttpServer(usersMockServer);
    await stopHttpServer(reviewsMockServer);
  });

  it('composes Connectors, Federation, and gRPC Mesh subgraphs through self-hosted Hive and executes a cross-subgraph query in Hive Gateway', async () => {
    const hiveBase = `http://127.0.0.1:${hiveServer.port}`;
    const extCompHostUrl = `http://127.0.0.1:${extComp.port}`;
    const extCompFromHiveUrl = `http://${HOST_GATEWAY}:${extComp.port}/compose`;
    const usersConnectorsSdl = buildUsersConnectorsSdl(usersBaseUrl);

    // Direct negative HMAC checks against the external composition container.
    const sampleBody = JSON.stringify([
      { name: 'users', url: usersBaseUrl, sdl: usersConnectorsSdl },
    ]);
    const missingSigRes = await fetch(`${extCompHostUrl}/compose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: sampleBody,
    });
    expect(missingSigRes.status).toBe(401);

    const badSigRes = await fetch(`${extCompHostUrl}/compose`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hive-signature-256': '0'.repeat(64),
      },
      body: sampleBody,
    });
    expect(badSigRes.status).toBe(401);
    expect(await badSigRes.text()).toBe('ERR_INVALID_SIGNATURE');

    // Non-interactive HTTP signup (no UI, no DB seed).
    const signupRes = await fetch(`${hiveBase}/auth-api/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        formFields: [
          { id: 'email', value: `e2e-${Date.now()}@example.com` },
          { id: 'password', value: 'ILikeBigTurtlesAndICannotLie47!' },
        ],
      }),
    });
    const signupBody = (await signupRes.json()) as { status?: string };
    expect(signupBody.status).toBe('OK');
    const cookieHeader = signupRes.headers
      .getSetCookie()
      .map(c => c.split(';')[0])
      .join('; ');
    expect(cookieHeader).toContain('sAccessToken=');

    async function gql<T = any>(
      query: string,
      variables: Record<string, unknown> = {},
    ): Promise<T> {
      const res = await fetch(`${hiveBase}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieHeader },
        body: JSON.stringify({ query, variables }),
      });
      const json = (await res.json()) as { data: T; errors?: unknown[] };
      expect(json.errors).toBeUndefined();
      return json.data;
    }

    // Create organization and Federation project (with default production target).
    const orgData = await gql(
      `mutation ($slug: String!) {
        createOrganization(input: { slug: $slug }) {
          ok { createdOrganizationPayload { organization { id slug } } }
          error { message }
        }
      }`,
      { slug: `mesh-e2e-${Date.now()}` },
    );
    expect(orgData.createOrganization.error).toBeNull();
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
    expect(projData.createProject.error).toBeNull();
    const project = projData.createProject.ok.createdProject;
    const target =
      projData.createProject.ok.createdTargets.find(
        (t: { slug: string }) => t.slug === 'production',
      ) || projData.createProject.ok.createdTargets[0];

    // Negative HMAC check through Hive: wrong secret must fail with ERR_INVALID_SIGNATURE.
    const wrongExt = await gql(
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
        endpoint: extCompFromHiveUrl,
        secret: 'deliberately-wrong-secret',
      },
    );
    expect(wrongExt.updateSchemaComposition.error).toBeNull();

    const failedExtTest = await gql(
      `query ($orgSlug: String!, $projSlug: String!) {
        testExternalSchemaComposition(selector: { organizationSlug: $orgSlug, projectSlug: $projSlug }) {
          ok { id }
          error { message }
        }
      }`,
      { orgSlug: org.slug, projSlug: project.slug },
    );
    expect(failedExtTest.testExternalSchemaComposition.ok).toBeNull();
    expect(failedExtTest.testExternalSchemaComposition.error?.message).toMatch(
      /ERR_INVALID_SIGNATURE|signature is invalid/i,
    );

    // Configure matching secret and confirm Hive's external composition test passes.
    const okExt = await gql(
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
        endpoint: extCompFromHiveUrl,
        secret: EXT_COMP_SECRET,
      },
    );
    expect(okExt.updateSchemaComposition.error).toBeNull();

    const okExtTest = await gql(
      `query ($orgSlug: String!, $projSlug: String!) {
        testExternalSchemaComposition(selector: { organizationSlug: $orgSlug, projectSlug: $projSlug }) {
          ok { id }
          error { message }
        }
      }`,
      { orgSlug: org.slug, projSlug: project.slug },
    );
    expect(okExtTest.testExternalSchemaComposition.error).toBeNull();

    // Create registry access token (for Hive CLI) and CDN access token (for artifact fetch + Gateway).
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
    expect(tokenData.createToken.error).toBeNull();
    const registryToken: string = tokenData.createToken.ok.secret;

    const cdnData = await gql(
      `mutation ($targetId: ID!) {
        createCdnAccessToken(input: { target: { byId: $targetId }, alias: "e2e-cdn" }) {
          ok { secretAccessToken cdnUrl }
          error { message }
        }
      }`,
      { targetId: target.id },
    );
    expect(cdnData.createCdnAccessToken.error).toBeNull();
    const { secretAccessToken: cdnToken, cdnUrl } = cdnData.createCdnAccessToken.ok;

    // Publish all 3 subgraphs with local @graphql-hive/cli.
    const hiveCliBin = resolveHiveCliBin();
    const usersFile = await tenvFs.tempfile('users.graphql', usersConnectorsSdl);
    const reviewsFile = await tenvFs.tempfile('reviews.graphql', REVIEWS_FEDERATION_SDL);
    const inventoryFile = await tenvFs.tempfile('inventory.graphql', INVENTORY_GRPC_MESH_SDL);

    function publishSubgraph(service: string, url: string, file: string) {
      execFileSync(
        process.execPath,
        [
          hiveCliBin,
          'schema:publish',
          '--registry.endpoint',
          `${hiveBase}/graphql`,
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
        { cwd: repoRoot, stdio: 'pipe', timeout: PUBLISH_TIMEOUT_MS },
      );
    }

    publishSubgraph('users', usersBaseUrl, usersFile);
    publishSubgraph('reviews', reviewsGraphqlUrl, reviewsFile);
    publishSubgraph('inventory', 'dns:///inventory.internal:50051', inventoryFile);

    // Fetch supergraph and public SDL from Hive CDN and assert contents.
    const sgRes = await fetch(`${cdnUrl}/supergraph`, {
      headers: { 'x-hive-cdn-key': cdnToken },
    });
    expect(sgRes.status).toBe(200);
    const supergraph = await sgRes.text();

    const sdlRes = await fetch(`${cdnUrl}/sdl`, {
      headers: { 'x-hive-cdn-key': cdnToken },
    });
    expect(sdlRes.status).toBe(200);
    const publicSdl = await sdlRes.text();

    expect(supergraph).toContain(`@join__graph(name: "users", url: "${usersBaseUrl}")`);
    expect(supergraph).toContain(`@join__graph(name: "reviews", url: "${reviewsGraphqlUrl}")`);
    expect(supergraph).toContain(
      '@join__graph(name: "inventory", url: "dns:///inventory.internal:50051")',
    );
    expect(supergraph).toContain('https://specs.apollo.dev/connect/v0.4');
    expect(supergraph).toContain('name: "source"');
    expect(supergraph).toContain(`baseURL: "${usersBaseUrl}"`);
    expect(supergraph).toContain('name: "connect"');
    expect(supergraph).toContain('/users/{$args.id}');
    expect(supergraph).toContain('https://specs.graphql-mesh.dev/core/v0.1');
    expect(supergraph).toContain('name: "transport"');
    expect(supergraph).toContain('kind: "protobuf"');
    expect(supergraph).toContain('name: "protobuf__rpc"');
    expect(supergraph).toContain('inventory.StockService');

    expect(validateSDL(parse(publicSdl))).toEqual([]);
    expect(publicSdl).toContain('user(id: ID!): User');
    expect(publicSdl).toContain('reviews: [Review!]!');
    expect(publicSdl).toContain('stock(sku: ID!): StockItem');
    expect(publicSdl).not.toContain('@join__');
    expect(publicSdl).not.toContain('@connect');
    expect(publicSdl).not.toContain('@source');
    expect(publicSdl).not.toContain('@transport');
    expect(publicSdl).not.toContain('TransportOptions');
    expect(publicSdl).not.toContain('@protobuf__rpc');

    // Start Hive Gateway pointed directly at Hive's CDN endpoint via tenv.serve and execute
    // a cross-subgraph query spanning Connectors (`users`) and Federation (`reviews`).
    // CDN endpoint and key are passed through the environment, not argv, since they come from Hive responses.
    const gw = await serve({
      args: [
        'supergraph',
        '--config-path',
        join(__dirname, 'gateway.config.mjs'),
        '--no-masked-errors',
      ],
      env: {
        HIVE_CDN_ENDPOINT: cdnUrl,
        HIVE_CDN_KEY: cdnToken,
      },
    });

    const queryResult = await gw.execute({
      query: /* GraphQL */ `
        query CrossSubgraphUserWithReviews {
          user(id: "u1") {
            id
            name
            reviews {
              id
              body
            }
          }
        }
      `,
    });

    expect(queryResult).toEqual({
      data: {
        user: {
          id: 'u1',
          name: 'Ada Lovelace',
          reviews: [
            {
              id: 'r1',
              body: 'Composed via Mesh external composition',
            },
          ],
        },
      },
    });
    expect(usersRestHits).toBeGreaterThanOrEqual(1);
    expect(reviewsEntityHits).toBeGreaterThanOrEqual(1);
  });
});
