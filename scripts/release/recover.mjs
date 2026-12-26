/**
 * Recover a Changesets publish that failed only because npm returned E409
 * for versions that are already staged, then became readable on the registry.
 */
import {
  isStagedVersionConflict,
  parseChangesetsPublishLog,
  unionPackages,
} from './publish-log.mjs';
import { waitForRegistryVersions } from './registry.mjs';
import { ensureGitTags } from './tags.mjs';

/**
 * @param {{
 *   output: string,
 *   exitCode: number,
 *   cwd: string,
 *   fetchImpl?: typeof fetch,
 *   waitOptions?: Parameters<typeof waitForRegistryVersions>[1],
 *   tagPackages?: (packages: { name: string, version: string }[], cwd: string) => void,
 * }} input
 */
export async function recoverStagedPublish(input) {
  if (input.exitCode === 0) return { recovered: false, packages: [] };
  const parsed = parseChangesetsPublishLog(input.output);
  if (parsed.failed.length === 0) return { recovered: false, packages: [] };
  if (!parsed.failed.every(isStagedVersionConflict)) {
    return { recovered: false, packages: [] };
  }

  const attempted = unionPackages(parsed.attempted, parsed.published, parsed.failed);
  await waitForRegistryVersions(attempted, {
    fetchImpl: input.fetchImpl,
    ...input.waitOptions,
  });
  const tagPackages = input.tagPackages || ensureGitTags;
  tagPackages(attempted, input.cwd);
  return { recovered: true, packages: attempted };
}
