/**
 * Read package versions from the public npm registry.
 */
import { packageKey } from './publish-log.mjs';

/** The registry npm publishes to. */
function registryUrl() {
  return (process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/$/, '');
}

/**
 * @param {string} name
 * @param {string} version
 */
export function registryVersionUrl(name, version) {
  return `${registryUrl()}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
}

/**
 * @param {string} url
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<any>} The response body, or null when the URL does not exist.
 */
async function fetchJson(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Registry lookup failed for ${url}: HTTP ${res.status}`);
  return res.json();
}

/**
 * @param {string} name
 * @param {string} version
 * @param {typeof fetch} [fetchImpl]
 */
export async function isVersionOnRegistry(name, version, fetchImpl = fetch) {
  const body = await fetchJson(registryVersionUrl(name, version), fetchImpl);
  return Boolean(body && (body.version === version || body._id === `${name}@${version}`));
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'devDependencies',
];

/**
 * The commit in the npm provenance statement of a version.
 * @param {{ name: string, version: string }} pkg
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<string | undefined>}
 */
async function provenanceCommit(pkg, fetchImpl) {
  const body = await fetchJson(
    `${registryUrl()}/-/npm/v1/attestations/${encodeURIComponent(packageKey(pkg))}`,
    fetchImpl,
  );
  const provenance = body?.attestations?.find(attestation =>
    attestation.predicateType?.startsWith('https://slsa.dev/provenance/'),
  );
  if (!provenance) return undefined;
  const statement = JSON.parse(
    Buffer.from(provenance.bundle.dsseEnvelope.payload, 'base64').toString('utf8'),
  );
  return statement.predicate?.buildDefinition?.resolvedDependencies?.[0]?.digest?.gitCommit;
}

/**
 * Fail unless every version on npm was published from the release commit and
 * is installable. Another workflow can publish a version first, for example a
 * pull request snapshot that did not rewrite `workspace:` ranges.
 * @param {{ name: string, version: string }[]} packages
 * @param {string} commit
 * @param {typeof fetch} [fetchImpl]
 */
export async function assertPublishedFromCommit(packages, commit, fetchImpl = fetch) {
  const problems = await Promise.all(
    packages.map(async pkg => {
      const manifest = await fetchJson(registryVersionUrl(pkg.name, pkg.version), fetchImpl);
      if (!manifest) return [`${packageKey(pkg)}: not found on npm`];
      const reasons = [];
      const source = manifest.gitHead || (await provenanceCommit(pkg, fetchImpl));
      if (source !== commit) {
        reasons.push(
          source ? `published from commit ${source}` : 'npm does not say which commit published it',
        );
      }
      for (const field of DEPENDENCY_FIELDS) {
        for (const [name, range] of Object.entries(manifest[field] || {})) {
          if (String(range).startsWith('workspace:')) reasons.push(`${field} has ${name}@${range}`);
        }
      }
      return reasons.length > 0 ? [`${packageKey(pkg)}: ${reasons.join('; ')}`] : [];
    }),
  );
  const lines = problems.flat();
  if (lines.length > 0) {
    throw new Error(
      `${lines.length} version(s) on npm are not from release commit ${commit}, or cannot be installed:\n${lines.join('\n')}`,
    );
  }
}

/**
 * Packages whose version npm already serves. Changesets skips these. Fails if
 * one does not come from the release commit or cannot be installed.
 * @param {{ name: string, version: string }[]} packages
 * @param {string} commit
 */
export async function findUploadedPackages(packages, commit) {
  const readable = await Promise.all(
    packages.map(pkg => isVersionOnRegistry(pkg.name, pkg.version)),
  );
  const uploaded = packages.filter((_, index) => readable[index]);
  await assertPublishedFromCommit(uploaded, commit);
  return uploaded;
}

/**
 * @param {{ name: string, version: string }[]} packages
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   intervalMs?: number,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 * }} [options]
 */
export async function waitForRegistryVersions(packages, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const intervalMs = options.intervalMs ?? 5000;
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const pending = new Map(packages.map(pkg => [packageKey(pkg), pkg]));
  const deadline = now() + timeoutMs;

  while (pending.size > 0) {
    for (const [key, pkg] of [...pending.entries()]) {
      if (await isVersionOnRegistry(pkg.name, pkg.version, fetchImpl)) pending.delete(key);
    }
    if (pending.size === 0) return;
    if (now() >= deadline) {
      throw new Error(`Timed out waiting for registry versions: ${[...pending.keys()].join(', ')}`);
    }
    await sleep(intervalMs);
  }
}
