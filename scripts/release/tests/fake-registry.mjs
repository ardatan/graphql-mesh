/**
 * In-memory npm registry for tests that run the real Changesets, Yarn and npm
 * commands. It answers from 127.0.0.1 and records every upload.
 */
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTempDir } from './fixtures.mjs';

/** Nothing listens here, so a request that leaves this machine fails at once. */
const BLOCKED_PROXY = 'http://127.0.0.1:9';

/**
 * @param {import('node:test').TestContext} t
 */
export async function startRegistry(t) {
  /** @type {Map<string, any>} */
  const manifests = new Map();
  /** Versions npm accepted from another publish and does not serve yet. */
  const staged = new Set();
  /** @type {{ id: string, tags: string[], manifest: any }[]} */
  const uploads = [];
  /** @type {string[]} */
  const rejected = [];

  function add(manifest) {
    const id = `${manifest.name}@${manifest.version}`;
    manifests.set(id, manifest);
    return id;
  }

  function publish(res, body) {
    const [manifest] = Object.values(body.versions);
    const id = `${manifest.name}@${manifest.version}`;
    if (manifests.has(id)) {
      rejected.push(id);
      // The other upload becomes readable after this publish was rejected.
      staged.delete(id);
      const error = `Cannot publish over previously staged version "${manifest.version}".`;
      return send(res, 409, { error });
    }
    add(manifest);
    uploads.push({ id, tags: Object.keys(body['dist-tags']), manifest });
    return send(res, 201, { ok: true });
  }

  function read(res, name, version) {
    const versions = Object.fromEntries(
      [...manifests]
        .filter(([id, manifest]) => manifest.name === name && !staged.has(id))
        .map(([, manifest]) => [manifest.version, manifest]),
    );
    const latest = Object.keys(versions).at(-1);
    if (!latest || (version && !versions[version])) return send(res, 404, { error: 'not_found' });
    return send(
      res,
      200,
      version ? versions[version] : { name, 'dist-tags': { latest }, versions },
    );
  }

  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'PUT') return publish(res, JSON.parse(body));
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1));
    const [, name, version] = path.match(/^((?:@[^/]+\/)?[^/]+)(?:\/(.+))?$/) || [];
    return read(res, name, version);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const host = `127.0.0.1:${server.address().port}`;
  const userconfig = join(makeTempDir(t), '.npmrc');
  writeFileSync(userconfig, `//${host}/:_authToken=test\n`);

  return {
    env: registryEnv(`http://${host}/`, userconfig),
    uploads,
    rejected,
    /** Add a readable version that an earlier publish uploaded. */
    add,
    /** Add a version that another publish uploaded and npm still holds back. */
    stage(manifest) {
      staged.add(add(manifest));
    },
  };
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * Environment that points npm, Yarn and the release scripts at the registry,
 * without credentials from the caller.
 * @param {string} url
 * @param {string} userconfig
 */
function registryEnv(url, userconfig) {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !/token|secret|^npm_|^yarn_|^github_|_proxy$/i.test(name),
  );
  return {
    ...Object.fromEntries(inherited),
    npm_config_registry: url,
    npm_config_userconfig: userconfig,
    npm_config_fetch_retries: '0',
    npm_config_provenance: 'false',
    npm_config_update_notifier: 'false',
    YARN_NPM_REGISTRY_SERVER: url,
    YARN_UNSAFE_HTTP_WHITELIST: '127.0.0.1',
    HTTP_PROXY: BLOCKED_PROXY,
    HTTPS_PROXY: BLOCKED_PROXY,
    NO_PROXY: '127.0.0.1',
    NODE_USE_ENV_PROXY: '1',
    // Each publish starts npm and Yarn many times.
    NODE_COMPILE_CACHE: join(tmpdir(), 'mesh-release-compile-cache'),
  };
}
