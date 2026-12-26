/**
 * Recover a Changesets publish that failed only because npm returned E409
 * for versions that are already staged.
 */
import {
  isStagedVersionConflict,
  packageKey,
  parseChangesetsPublishLog,
  unionPackages,
} from './publish-log.mjs';
import { assertPublishedFromCommit, waitForRegistryVersions } from './registry.mjs';
import { ensureGitTags, headCommit } from './tags.mjs';

/**
 * Changesets publishes dependency chunks in order and stops after the first
 * chunk with a failure, so later packages are listed but never tried. Wait for
 * the rejected versions to become readable, check that they come from the
 * release commit, then run Changesets again for the packages it did not try.
 * @param {{
 *   output: string,
 *   exitCode: number,
 *   cwd: string,
 *   publish?: () => Promise<{ exitCode: number, output: string }>,
 *   fetchImpl?: typeof fetch,
 *   waitOptions?: Parameters<typeof waitForRegistryVersions>[1],
 *   tagPackages?: (packages: { name: string, version: string }[], cwd: string) => void,
 * }} input
 * @returns {Promise<{
 *   exitCode: number,
 *   recovered: boolean,
 *   packages: { name: string, version: string }[],
 * }>}
 */
export async function recoverStagedPublish(input) {
  let { exitCode, output } = input;
  /** @type {{ name: string, version: string }[]} */
  let packages = [];
  /** @type {Set<string>} */
  const published = new Set();
  /** @type {Set<string>} */
  const conflicts = new Set();

  while (true) {
    const log = parseChangesetsPublishLog(output);
    packages = unionPackages(packages, log.attempted, log.published, log.failed);
    for (const pkg of log.published) published.add(packageKey(pkg));
    if (exitCode === 0) break;
    if (log.failed.length === 0 || !log.failed.every(isStagedVersionConflict)) {
      return { exitCode, recovered: false, packages };
    }
    // A version that was already readable must not conflict again.
    if (log.failed.some(pkg => conflicts.has(packageKey(pkg)))) {
      return { exitCode, recovered: false, packages };
    }
    for (const pkg of log.failed) conflicts.add(packageKey(pkg));

    const tried = new Set([...log.published, ...log.failed].map(packageKey));
    const untried = log.attempted.filter(pkg => !tried.has(packageKey(pkg)));
    // Changesets publishes every version it cannot read on npm. Before it runs
    // again, versions npm has just accepted must be readable too, or it would
    // publish them a second time.
    await waitForRegistryVersions(
      untried.length > 0 ? unionPackages(log.failed, log.published) : log.failed,
      { fetchImpl: input.fetchImpl, ...input.waitOptions },
    );
    await assertPublishedFromCommit(log.failed, headCommit(input.cwd), input.fetchImpl);
    if (untried.length === 0) break;
    if (!input.publish) {
      throw new Error(`Packages were not published: ${untried.map(packageKey).join(', ')}`);
    }
    ({ exitCode, output } = await input.publish());
  }

  if (conflicts.size === 0) return { exitCode: 0, recovered: false, packages };
  // The other publisher can also have uploaded packages Changesets had not tried,
  // and the next run then skips them as already published.
  await assertPublishedFromCommit(
    packages.filter(pkg => !published.has(packageKey(pkg))),
    headCommit(input.cwd),
    input.fetchImpl,
  );
  const tagPackages = input.tagPackages || ensureGitTags;
  tagPackages(packages, input.cwd);
  return { exitCode: 0, recovered: true, packages };
}
