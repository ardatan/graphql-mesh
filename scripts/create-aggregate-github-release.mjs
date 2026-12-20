/**
 * Create a dated aggregate GitHub Release after changeset publish.
 *
 * changesets-action's createGithubReleases: "aggregate" builds the same
 * shape but does not clip bodies. GitHub rejects Release bodies over
 * 125000 characters, which historically failed the Mesh release job after
 * npm publish. This script matches the aggregate tag/name style and clips
 * with a short notice when needed.
 *
 * Env:
 *   GITHUB_TOKEN / GH_TOKEN (required)
 *   PUBLISHED_PACKAGES — JSON [{ name, version }, ...] from changesets-action
 *   GITHUB_REPOSITORY — owner/repo (default ardatan/graphql-mesh)
 *   GITHUB_RELEASE_NAME — optional title (default: today's UTC "Month D, YYYY")
 *   GITHUB_RELEASE_TAG — optional tag; must match release-<digits> (default: release-<ms>)
 *   GITHUB_SHA — optional; set as target_commitish so the tag matches the
 *     commit that produced the notes (workflow run SHA)
 *
 * Reconciliation: a draft marked mesh-pending-aggregate-attempted means a
 * create request may have reached GitHub. If that dated Release is absent
 * and its tag remains, do not delete the draft and do not republish those
 * versions. If the Release and the tag are both absent, the create did not
 * leave a Release, so a later run can retry. After confirming GitHub never
 * created the Release, delete only that attempted draft and rerun the
 * publisher. A definitive 400, 401, 403, or 404 create rejection clears the
 * attempt so a later run can retry. If that cleanup fails, the next run
 * uses the same tag check.
 */
import { fileURLToPath } from 'node:url';
import { getPackages } from '@manypkg/get-packages';
import {
  deleteAttemptedPendingDrafts,
  deleteRelease,
  listReleases,
  markPublicationAttempted,
  markPublicationConfirmed,
  releaseTagExists,
  syncPendingDrafts,
  upsertPendingAggregate,
} from './aggregate-github-releases.mjs';
import {
  aggregateRunMarker,
  attemptedPendingAggregateDrafts,
  packageCanSupplyNotes,
  packagesFromConfirmedDrafts,
  pendingAggregateDrafts,
  pendingPackagesFromReleases,
  pendingPackagesStillOpen,
  retainedPendingPackages,
  unionPublishedPackages,
} from './aggregate-pending-record.mjs';
import { writeAdditionalRecoveryRecord, writeRecoveryRecord } from './aggregate-recovery-refs.mjs';
import {
  deleteRecoveryRecordsPendingFirst,
  deleteSettledConfirmedDrafts,
  readRecoveryRecords,
  settleRecoveryAfterPublish,
  syncRecoveryRecord,
} from './aggregate-recovery-state.mjs';
import {
  buildAggregateReleaseBody,
  clipReleaseBody,
  defaultReleaseName,
  GITHUB_RELEASE_BODY_LIMIT,
  GITHUB_RELEASE_BODY_SOFT_LIMIT,
  isPublisherAggregateRelease,
  parseAttemptedPendingAggregate,
  publishedPackagesMarker,
  resolveReleaseTag,
} from './aggregate-release-body.mjs';

export async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) throw new Error('GITHUB_TOKEN or GH_TOKEN is required');

  const raw = process.env.PUBLISHED_PACKAGES || '[]';
  /** @type {{ name: string, version: string }[]} */
  const requested = JSON.parse(raw);
  if (!Array.isArray(requested)) {
    throw new Error('PUBLISHED_PACKAGES must be a JSON array');
  }

  const repo = process.env.GITHUB_REPOSITORY || 'ardatan/graphql-mesh';
  const [owner, repoName] = repo.split('/');
  if (!owner || !repoName) throw new Error(`Invalid GITHUB_REPOSITORY: ${repo}`);

  // Record the just-published batch before the Releases lookup. The git ref
  // remains if both the lookup and pending-draft creation fail.
  let recorded = [];
  /** @type {{ name: string, version: string }[]} */
  let confirmedRecorded = [];
  let recoveryRecordReadable = true;
  /** @type {{ name: string, sha: string }[]} */
  const runRecoveryRefs = [];
  try {
    const records = await readRecoveryRecords(owner, repoName, token);
    recorded = unionPublishedPackages(...records.map(record => record.packages));
    confirmedRecorded = unionPublishedPackages(
      ...records.map(record => record.confirmedPackages || []),
    );
  } catch (err) {
    if (requested.length === 0) throw err;
    recoveryRecordReadable = false;
    console.error(err);
  }
  if (requested.length > 0) {
    try {
      if (recoveryRecordReadable) {
        const written = await writeRecoveryRecord(
          owner,
          repoName,
          token,
          unionPublishedPackages(requested, recorded),
        );
        runRecoveryRefs.push(written);
      } else {
        // Keep the unread batch on its existing ref. Record this publish beside it.
        const written = await writeAdditionalRecoveryRecord(owner, repoName, token, requested);
        runRecoveryRefs.push(written);
      }
    } catch (err) {
      // Git Data can fail after npm publish. Keep existing recovery refs and
      // still attempt the Releases path and pending-draft persistence.
      console.error(err);
    }
  }
  const confirmPublishedRecovery = async (publishedPackages, skippedPending) => {
    const written = await settleRecoveryAfterPublish(
      owner,
      repoName,
      token,
      publishedPackages,
      skippedPending,
      recoveryRecordReadable,
    );
    if (written) runRecoveryRefs.push(written);
  };
  const cleanupRecoveryAfterDrafts = async skippedPending => {
    if (recoveryRecordReadable) {
      await syncRecoveryRecord(owner, repoName, token, skippedPending);
      return;
    }
    if (skippedPending.length > 0) {
      const written = await writeAdditionalRecoveryRecord(owner, repoName, token, skippedPending);
      runRecoveryRefs.push(written);
    }
    const keep = skippedPending.length > 0 ? runRecoveryRefs[runRecoveryRefs.length - 1] : null;
    const records = await readRecoveryRecords(owner, repoName, token);
    const owned = records.filter(record =>
      runRecoveryRefs.some(item => item.name === record.name && item.sha === record.sha),
    );
    await deleteRecoveryRecordsPendingFirst(owner, repoName, token, owned, keep);
  };
  const acknowledgePublication = async (publishedPackages, skippedPending) => {
    try {
      await confirmPublishedRecovery(publishedPackages, skippedPending);
    } catch (err) {
      console.error(err);
      await markPublicationConfirmed(owner, repoName, token, publishedPackages, skippedPending);
      throw err;
    }
  };

  /** @type {Awaited<ReturnType<typeof listReleases>>} */
  let releases;
  try {
    releases = await listReleases(owner, repoName, token);
  } catch (err) {
    // The batch is already on npm. Persist it before failing so a later
    // no-op master run can recover it without reconstructing workspace versions.
    if (requested.length > 0) {
      try {
        await upsertPendingAggregate(owner, repoName, token, undefined, requested);
        console.error(
          'Recorded the published batch in a pending draft after the Releases lookup failed.',
        );
      } catch (persistErr) {
        console.error(persistErr);
      }
    }
    throw err;
  }
  const pendingDrafts = pendingAggregateDrafts(releases);
  const pending = pendingDrafts[0];
  const confirmedKeys = new Set(
    unionPublishedPackages(confirmedRecorded, packagesFromConfirmedDrafts(releases)).map(
      pkg => `${pkg.name}@${pkg.version}`,
    ),
  );
  const unresolvedAttempted = [];
  for (const draft of attemptedPendingAggregateDrafts(releases)) {
    const parsed = parseAttemptedPendingAggregate(draft.body);
    if (!parsed) continue;
    const open = pendingPackagesStillOpen(parsed.packages, releases);
    if (open.length === 0) continue;
    let tagPresent = true;
    try {
      tagPresent = await releaseTagExists(owner, repoName, token, parsed.tag);
    } catch (err) {
      console.error(err);
    }
    if (!tagPresent) {
      try {
        await deleteRelease(owner, repoName, token, draft.id);
      } catch (err) {
        console.error(err);
      }
      continue;
    }
    unresolvedAttempted.push(...open);
  }
  const openAttempted = unionPublishedPackages(unresolvedAttempted);
  const unresolvedKeys = new Set(openAttempted.map(pkg => `${pkg.name}@${pkg.version}`));
  if (openAttempted.length > 0) {
    console.error(
      `Aggregate publication was attempted and the Release is absent for ${openAttempted
        .map(pkg => `${pkg.name}@${pkg.version}`)
        .join(', ')}. Leaving that batch unresolved.`,
    );
  }
  const pendingPackages = unionPublishedPackages(
    pendingPackagesFromReleases(releases),
    recorded,
  ).filter(
    pkg =>
      !confirmedKeys.has(`${pkg.name}@${pkg.version}`) &&
      !unresolvedKeys.has(`${pkg.name}@${pkg.version}`),
  );
  const workspace = await getPackages(process.cwd());
  // Recover only the pending draft. Do not reconstruct withdrawn current
  // versions from the workspace changelog on a later no-op master run.
  const openPending = pendingPackagesStillOpen(pendingPackages, releases);
  const missingRequested = requested.filter(pkg => !packageCanSupplyNotes(pkg, workspace.packages));
  if (missingRequested.length > 0) {
    throw new Error(
      `Published package notes missing for ${missingRequested
        .map(pkg => `${pkg.name}@${pkg.version}`)
        .join(', ')}`,
    );
  }
  const recoverablePending = openPending.filter(pkg =>
    packageCanSupplyNotes(pkg, workspace.packages),
  );
  const skippedPending = openPending.filter(pkg => !packageCanSupplyNotes(pkg, workspace.packages));
  if (skippedPending.length > 0) {
    console.log(
      `Skipping pending packages whose notes are unavailable: ${skippedPending
        .map(pkg => `${pkg.name}@${pkg.version}`)
        .join(', ')}`,
    );
  }
  const published = unionPublishedPackages(
    requested.filter(pkg => !unresolvedKeys.has(`${pkg.name}@${pkg.version}`)),
    recoverablePending,
  );
  if (published.length === 0) {
    console.log('No published packages; skipping aggregate GitHub Release.');
    await syncPendingDrafts(owner, repoName, token, skippedPending);
    await cleanupRecoveryAfterDrafts(skippedPending);
    await deleteSettledConfirmedDrafts(owner, repoName, token);
    return;
  }

  const marker = publishedPackagesMarker(published);
  const runMarker = aggregateRunMarker();
  const existing = releases.find(release => isPublisherAggregateRelease(release, marker));
  if (existing) {
    console.log(
      `Skipping aggregate Release; already published as ${existing.tag_name} (${existing.html_url})`,
    );
    await acknowledgePublication(published, skippedPending);
    await deleteAttemptedPendingDrafts(owner, repoName, token, published);
    await syncPendingDrafts(owner, repoName, token, skippedPending);
    await cleanupRecoveryAfterDrafts(skippedPending);
    await deleteSettledConfirmedDrafts(owner, repoName, token);
    return;
  }

  await upsertPendingAggregate(
    owner,
    repoName,
    token,
    pending,
    retainedPendingPackages(published, skippedPending),
  );
  for (const extra of pendingDrafts.slice(1)) {
    await deleteRelease(owner, repoName, token, extra.id);
  }
  const fullBody = await buildAggregateReleaseBody(published, workspace);
  const prefix = runMarker ? `${marker}\n${runMarker}\n\n` : `${marker}\n\n`;
  const { body: clippedNotes, clipped } = clipReleaseBody(
    fullBody,
    Math.max(0, GITHUB_RELEASE_BODY_SOFT_LIMIT - prefix.length),
  );
  const body = `${prefix}${clippedNotes}`;
  if (body.length > GITHUB_RELEASE_BODY_LIMIT) {
    throw new Error(
      `Clipped body still exceeds GitHub limit (${body.length} > ${GITHUB_RELEASE_BODY_LIMIT})`,
    );
  }
  const name = process.env.GITHUB_RELEASE_NAME || defaultReleaseName();
  const tag_name = resolveReleaseTag(process.env.GITHUB_RELEASE_TAG);
  await markPublicationAttempted(owner, repoName, token, tag_name, published);
  const prerelease = published.every(p => String(p.version).includes('-'));
  const target_commitish = process.env.GITHUB_SHA || undefined;

  /** @type {Record<string, unknown>} */
  const payload = {
    name,
    tag_name,
    body,
    draft: false,
    prerelease,
    make_latest: 'true',
  };
  if (target_commitish) payload.target_commitish = target_commitish;

  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'graphql-mesh-aggregate-release',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    // 408, 409, 422, and 5xx can mean the Release was created. Keep the attempt.
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
      try {
        await deleteAttemptedPendingDrafts(owner, repoName, token, published);
      } catch (err) {
        console.error(err);
      }
    }
    throw new Error(`GitHub createRelease ${res.status}: ${text.slice(0, 400)}`);
  }
  const created = await res.json();
  console.log(
    `Created aggregate Release ${created.html_url} (${body.length} chars${clipped ? ', clipped' : ''})`,
  );
  await acknowledgePublication(published, skippedPending);
  await deleteAttemptedPendingDrafts(owner, repoName, token, published);
  await syncPendingDrafts(owner, repoName, token, skippedPending);
  await cleanupRecoveryAfterDrafts(skippedPending);
  await deleteSettledConfirmedDrafts(owner, repoName, token);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
