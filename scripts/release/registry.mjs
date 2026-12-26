/**
 * Read package versions from the public npm registry.
 */
import { packageKey } from './publish-log.mjs';

/**
 * @param {string} name
 * @param {string} version
 */
export function registryVersionUrl(name, version) {
  return `https://registry.npmjs.org/${name.replace('/', '%2f')}/${encodeURIComponent(version)}`;
}

/**
 * @param {string} name
 * @param {string} version
 * @param {typeof fetch} [fetchImpl]
 */
export async function isVersionOnRegistry(name, version, fetchImpl = fetch) {
  const res = await fetchImpl(registryVersionUrl(name, version), {
    headers: { accept: 'application/json' },
  });
  if (res.status === 404) return false;
  if (!res.ok) {
    throw new Error(`Registry lookup failed for ${name}@${version}: HTTP ${res.status}`);
  }
  const body = await res.json();
  return Boolean(body && (body.version === version || body._id === `${name}@${version}`));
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
