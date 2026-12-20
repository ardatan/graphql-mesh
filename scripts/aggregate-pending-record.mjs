import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  advanceChangelogScan,
  getChangelogEntry,
  leadingIndentColumns,
} from './aggregate-changelog.mjs';
import {
  parseAttemptedPendingAggregate,
  parsePendingAggregateMarker,
} from './aggregate-release-body.mjs';

/** Draft tag that records a batch before the dated Release is created. */
export const PENDING_AGGREGATE_TAG = 'mesh-pending-aggregate';

/**
 * Branch that records a published batch when the Releases API cannot.
 * The release workflow does not run on branch pushes other than master.
 */
export const RECOVERY_REF = 'heads/mesh-aggregate-recovery';

/**
 * True for the primary recovery ref or a sibling ref written when the
 * existing recovery record could not be read.
 * @param {string | null | undefined} ref
 */
export function isRecoveryRef(ref) {
  const name = String(ref || '').replace(/^refs\//, '');
  return name === RECOVERY_REF || name.startsWith(`${RECOVERY_REF}-`);
}

/**
 * Package versions already recorded on dated aggregate Releases.
 * @param {{ tag_name: string, body?: string | null, draft?: boolean }[]} releases
 * @returns {Set<string>}
 */
export function releasedPackageKeys(releases) {
  const seen = new Set();
  for (const release of releases) {
    if (release.draft) continue;
    if (!/^release-\d+$/.test(release.tag_name)) continue;
    const body = release.body || '';
    const leading = /^<!--\s*mesh-aggregate:([^>]*?)\s*-->/.exec(body.trimStart());
    if (leading) {
      for (const item of leading[1].split(',')) {
        const key = item.trim();
        if (key) seen.add(key);
      }
      continue;
    }
    const state = { openFence: null, listIndent: null };
    for (const line of body.split(/\r?\n/)) {
      advanceChangelogScan(state, line);
      // Use the post-scan fence state so a heading that exits an unclosed
      // list-scoped fence is still recorded.
      if (state.openFence != null || leadingIndentColumns(line) > 3) continue;
      const heading =
        /^## ((?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+)@(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$/.exec(
          line,
        );
      if (heading) seen.add(`${heading[1]}@${heading[2]}`);
    }
  }
  return seen;
}

/**
 * Current publishable versions that no dated aggregate has recorded yet.
 * @param {{ dir: string, packageJson: { name?: string, version?: string, private?: boolean } }[]} packages
 * @param {{ tag_name: string, body?: string | null, draft?: boolean }[]} releases
 * @returns {{ name: string, version: string }[]}
 */
export function packagesMissingAggregateNotes(packages, releases) {
  const seen = releasedPackageKeys(releases);
  /** @type {{ name: string, version: string }[]} */
  const missing = [];
  for (const pkg of packages) {
    const name = pkg.packageJson?.name;
    const version = pkg.packageJson?.version;
    if (!name || !version || pkg.packageJson.private) continue;
    if (seen.has(`${name}@${version}`)) continue;
    const changelogPath = join(pkg.dir, 'CHANGELOG.md');
    if (!existsSync(changelogPath)) continue;
    if (!getChangelogEntry(readFileSync(changelogPath, 'utf8'), version)) continue;
    missing.push({ name, version });
  }
  return missing;
}

/**
 * @param {{ name: string, version: string }[][]} groups
 * @returns {{ name: string, version: string }[]}
 */
export function unionPublishedPackages(...groups) {
  const byKey = new Map();
  for (const group of groups) {
    for (const pkg of group || []) {
      if (!pkg?.name || !pkg?.version) continue;
      byKey.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version });
    }
  }
  return [...byKey.values()];
}

/**
 * Pending versions that are not already recorded on a public dated aggregate.
 * @param {{ name: string, version: string }[]} pendingPackages
 * @param {{ tag_name: string, body?: string | null, draft?: boolean }[]} releases
 */
export function pendingPackagesStillOpen(pendingPackages, releases) {
  const seen = releasedPackageKeys(releases);
  return (pendingPackages || []).filter(
    pkg => pkg?.name && pkg?.version && !seen.has(`${pkg.name}@${pkg.version}`),
  );
}

/**
 * Draft releases that record a batch still waiting for a dated aggregate.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function pendingAggregateDrafts(releases) {
  return (releases || []).filter(
    release =>
      release.draft &&
      release.tag_name === PENDING_AGGREGATE_TAG &&
      parsePendingAggregateMarker(release.body) &&
      !/^<!--\s*mesh-pending-aggregate-confirmed:/.test(String(release.body || '').trimStart()),
  );
}

/**
 * Drafts this publisher already marked confirmed after creating the aggregate.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function confirmedPendingAggregateDrafts(releases) {
  return (releases || []).filter(
    release =>
      release.draft &&
      release.tag_name === PENDING_AGGREGATE_TAG &&
      /^<!--\s*mesh-pending-aggregate-confirmed:/.test(String(release.body || '').trimStart()),
  );
}

/**
 * Union package versions recorded on every pending aggregate draft.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function pendingPackagesFromReleases(releases) {
  return unionPublishedPackages(
    ...pendingAggregateDrafts(releases).map(draft => parsePendingAggregateMarker(draft.body) || []),
  );
}

/**
 * Package versions acknowledged on a confirmed pending draft.
 * These stay suppressed until recovery refs no longer hold a pending copy.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function packagesFromConfirmedDrafts(releases) {
  return unionPublishedPackages(
    ...confirmedPendingAggregateDrafts(releases).map(
      draft => parsePendingAggregateMarker(draft.body) || [],
    ),
  );
}

/**
 * Drafts whose create request was sent and whose outcome is not yet confirmed.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function attemptedPendingAggregateDrafts(releases) {
  return (releases || []).filter(
    release =>
      release.draft &&
      release.tag_name === PENDING_AGGREGATE_TAG &&
      parseAttemptedPendingAggregate(release.body),
  );
}

/**
 * Package versions recorded on an attempted publication draft.
 * @param {{ tag_name: string, draft?: boolean, body?: string | null }[]} releases
 */
export function packagesFromAttemptedDrafts(releases) {
  return unionPublishedPackages(
    ...attemptedPendingAggregateDrafts(releases).map(
      draft => parseAttemptedPendingAggregate(draft.body)?.packages || [],
    ),
  );
}

/**
 * Keep unavailable pending versions in the draft while publishing the rest.
 * @param {{ name: string, version: string }[]} published
 * @param {{ name: string, version: string }[]} skippedPending
 */
export function retainedPendingPackages(published, skippedPending) {
  return unionPublishedPackages(published, skippedPending);
}

/**
 * @param {{ name: string, version: string }[]} packages
 * @param {boolean} [confirmed]
 * @param {{ name: string, version: string }[]} [confirmedPackages]
 */
export function recoveryRecordBody(packages, confirmed = false, confirmedPackages = []) {
  const pending = unionPublishedPackages(packages);
  const confirmedList = unionPublishedPackages(confirmedPackages, confirmed ? packages : []);
  if (confirmedList.length === 0) return `${JSON.stringify(pending, null, 2)}\n`;
  if (pending.length === 0 || confirmed) {
    return `${JSON.stringify({ packages: confirmedList, confirmed: true }, null, 2)}\n`;
  }
  return `${JSON.stringify({ packages: pending, confirmedPackages: confirmedList }, null, 2)}\n`;
}

/**
 * @param {string | null | undefined} text
 * @returns {{ packages: { name: string, version: string }[], confirmedPackages: { name: string, version: string }[], confirmed: boolean, valid: boolean }}
 */
export function parseRecoveryRecordState(text) {
  const invalid = { packages: [], confirmedPackages: [], confirmed: false, valid: false };
  if (!text) return invalid;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalid;
  }
  if (Array.isArray(parsed)) {
    return {
      packages: unionPublishedPackages(parsed),
      confirmedPackages: [],
      confirmed: false,
      valid: true,
    };
  }
  if (parsed && Array.isArray(parsed.packages)) {
    const listed = unionPublishedPackages(parsed.packages);
    const extraConfirmed = Array.isArray(parsed.confirmedPackages)
      ? unionPublishedPackages(parsed.confirmedPackages)
      : [];
    if (parsed.confirmed === true && extraConfirmed.length === 0) {
      return { packages: [], confirmedPackages: listed, confirmed: true, valid: true };
    }
    const confirmedKeys = new Set(extraConfirmed.map(pkg => `${pkg.name}@${pkg.version}`));
    const pending = listed.filter(pkg => !confirmedKeys.has(`${pkg.name}@${pkg.version}`));
    return {
      packages: pending,
      confirmedPackages: extraConfirmed,
      confirmed: extraConfirmed.length > 0 && pending.length === 0,
      valid: true,
    };
  }
  return invalid;
}

/**
 * @param {string | null | undefined} text
 * @returns {{ name: string, version: string }[]}
 */
export function parseRecoveryRecord(text) {
  const state = parseRecoveryRecordState(text);
  return unionPublishedPackages(state.packages, state.confirmedPackages);
}

/**
 * True when the workspace still has this package and changelog heading.
 * @param {{ name: string, version: string }} pkg
 * @param {{ dir: string, packageJson: { name?: string } }[]} packages
 */
export function packageCanSupplyNotes(pkg, packages) {
  const found = packages.find(item => item.packageJson?.name === pkg.name);
  if (!found) return false;
  const changelogPath = join(found.dir, 'CHANGELOG.md');
  if (!existsSync(changelogPath)) return false;
  return Boolean(getChangelogEntry(readFileSync(changelogPath, 'utf8'), pkg.version));
}

/**
 * Stamp the workflow run that created the aggregate so the website can match it.
 * @param {string} [runId]
 * @param {string} [runAttempt]
 */
export function aggregateRunMarker(
  runId = process.env.GITHUB_RUN_ID,
  runAttempt = process.env.GITHUB_RUN_ATTEMPT,
) {
  const id = String(runId || '').trim();
  const attempt = String(runAttempt || '').trim();
  if (!/^\d+$/.test(id) || !/^\d+$/.test(attempt)) return '';
  return `<!-- mesh-aggregate-run:${id}:${attempt} -->`;
}
