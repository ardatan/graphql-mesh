import { deleteRelease, githubJson, listReleases } from './aggregate-github-releases.mjs';
import {
  confirmedPendingAggregateDrafts,
  isRecoveryRef,
  RECOVERY_REF,
  unionPublishedPackages,
} from './aggregate-pending-record.mjs';
import {
  deleteOwnedRecoveryRef,
  readRecoveryRecordFromCommit,
  writeAdditionalRecoveryRecord,
  writeRecoveryRecord,
} from './aggregate-recovery-refs.mjs';
import { parsePendingAggregateMarker } from './aggregate-release-body.mjs';

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @returns {Promise<{ ref: string, object?: { sha?: string } }[]>}
 */
export async function listRecoveryRefs(owner, repoName, token) {
  const refs = await githubJson(owner, repoName, token, `/git/matching-refs/${RECOVERY_REF}`);
  if (!Array.isArray(refs)) return [];
  return refs.filter(item => isRecoveryRef(item?.ref) && item?.object?.sha);
}

/**
 * Recovery refs whose commit contains a pending aggregate record.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 */
export async function readRecoveryRecords(owner, repoName, token) {
  const refs = await listRecoveryRefs(owner, repoName, token);
  const records = [];
  for (const ref of refs) {
    const name = ref.ref.replace(/^refs\//, '');
    const sha = ref.object.sha;
    const state = await readRecoveryRecordFromCommit(owner, repoName, token, sha);
    if (!state.owned) continue;
    records.push({
      name,
      sha,
      packages: state.packages,
      confirmedPackages: state.confirmedPackages,
      confirmed: state.confirmed,
    });
  }
  return records;
}

/**
 * Read every unconfirmed batch recorded outside the Releases API.
 * Confirmed records are batches whose aggregate Release was already created.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 */
export async function readRecoveryRecord(owner, repoName, token) {
  const records = await readRecoveryRecords(owner, repoName, token);
  return unionPublishedPackages(...records.map(record => record.packages));
}

function recordHasPending(record) {
  return (record.packages || []).length > 0;
}

function recordHasConfirmation(record) {
  return (record.confirmedPackages || []).length > 0;
}

function packageKey(pkg) {
  return `${pkg.name}@${pkg.version}`;
}

/**
 * Delete pending-only recovery refs before confirmation refs. A mixed record
 * holds both pending packages and confirmations, so it stays until those
 * pending copies are recorded elsewhere and its confirmations are no longer
 * the only suppression for a remaining pending copy.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, sha: string, packages?: { name: string, version: string }[], confirmedPackages?: { name: string, version: string }[] }[]} records
 * @param {{ name: string, sha: string } | null} [keep]
 */
export async function deleteRecoveryRecordsPendingFirst(
  owner,
  repoName,
  token,
  records,
  keep = null,
) {
  const kept = record => keep && record.name === keep.name && record.sha === keep.sha;
  const pendingOnly = record => recordHasPending(record) && !recordHasConfirmation(record);
  const cleaning = new Set(records.map(record => `${record.name}@${record.sha}`));
  const inCleanup = record => cleaning.has(`${record.name}@${record.sha}`);
  for (const record of records) {
    if (kept(record) || !pendingOnly(record)) continue;
    await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
  }
  const remaining = await readRecoveryRecords(owner, repoName, token);
  if (remaining.some(record => inCleanup(record) && !kept(record) && pendingOnly(record))) return;
  const pendingKeys = new Set(remaining.flatMap(record => (record.packages || []).map(packageKey)));
  for (const record of remaining) {
    if (!inCleanup(record) || kept(record) || recordHasPending(record)) continue;
    const confirmed = record.confirmedPackages || [];
    if (confirmed.some(pkg => pendingKeys.has(packageKey(pkg)))) continue;
    await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
  }
  const afterConfirmations = await readRecoveryRecords(owner, repoName, token);
  for (const record of afterConfirmations) {
    if (
      !inCleanup(record) ||
      kept(record) ||
      !recordHasPending(record) ||
      !recordHasConfirmation(record)
    ) {
      continue;
    }
    const confirmedKeys = new Set(
      afterConfirmations.flatMap(other => (other.confirmedPackages || []).map(packageKey)),
    );
    const pendingHeldElsewhere = (record.packages || []).every(
      pkg =>
        confirmedKeys.has(packageKey(pkg)) ||
        afterConfirmations.some(
          other =>
            (other.name !== record.name || other.sha !== record.sha) &&
            (other.packages || []).some(item => packageKey(item) === packageKey(pkg)),
        ),
    );
    if (!pendingHeldElsewhere) continue;
    const confirmationHeldElsewhere = (record.confirmedPackages || []).every(
      pkg =>
        !afterConfirmations.some(other =>
          (other.packages || []).some(item => packageKey(item) === packageKey(pkg)),
        ) ||
        afterConfirmations.some(
          other =>
            (other.name !== record.name || other.sha !== record.sha) &&
            (other.confirmedPackages || []).some(item => packageKey(item) === packageKey(pkg)),
        ),
    );
    if (!confirmationHeldElsewhere) continue;
    await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
  }
}

/**
 * Delete confirmed drafts only when no pending recovery copy still needs them.
 * If recovery refs cannot be read, keep every confirmation.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 */
export async function deleteSettledConfirmedDrafts(owner, repoName, token) {
  let records;
  try {
    records = await readRecoveryRecords(owner, repoName, token);
  } catch (err) {
    console.error(err);
    return;
  }
  const pendingKeys = new Set(records.flatMap(record => (record.packages || []).map(packageKey)));
  const releases = await listReleases(owner, repoName, token);
  for (const draft of confirmedPendingAggregateDrafts(releases)) {
    const packages = parsePendingAggregateMarker(draft.body) || [];
    if (packages.some(pkg => pendingKeys.has(packageKey(pkg)))) continue;
    await deleteRelease(owner, repoName, token, draft.id);
  }
}

export async function syncRecoveryRecord(owner, repoName, token, packages) {
  const records = await readRecoveryRecords(owner, repoName, token);
  const confirmed = unionPublishedPackages(
    ...records.map(record => record.confirmedPackages || []),
  );
  if (packages.length === 0) {
    if (confirmed.length > 0 && records.some(recordHasPending)) {
      await writeAdditionalRecoveryRecord(owner, repoName, token, [], confirmed);
    }
    await deleteRecoveryRecordsPendingFirst(
      owner,
      repoName,
      token,
      await readRecoveryRecords(owner, repoName, token),
    );
    return;
  }
  let confirmation = null;
  if (confirmed.length > 0) {
    confirmation = await writeAdditionalRecoveryRecord(owner, repoName, token, [], confirmed);
  }
  const written = await writeRecoveryRecord(owner, repoName, token, packages);
  await deleteRecoveryRecordsPendingFirst(owner, repoName, token, records, written);
  const remaining = await readRecoveryRecords(owner, repoName, token);
  const pendingKeys = new Set(
    remaining.flatMap(record => (record.packages || []).map(pkg => `${pkg.name}@${pkg.version}`)),
  );
  const confirmationStillNeeded = confirmed.some(pkg =>
    pendingKeys.has(`${pkg.name}@${pkg.version}`),
  );
  if (!confirmationStillNeeded && confirmation) {
    await deleteOwnedRecoveryRef(owner, repoName, token, confirmation.name, confirmation.sha);
  }
}

/**
 * After a public aggregate is created, confirm only the versions that were
 * published. Skipped versions stay unconfirmed, and existing refs are not
 * rewritten in place.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} publishedPackages
 * @param {{ name: string, version: string }[]} skippedPending
 * @param {boolean} recoveryRecordReadable
 * @returns {Promise<{ name: string, sha: string } | null>}
 */
export async function settleRecoveryAfterPublish(
  owner,
  repoName,
  token,
  publishedPackages,
  skippedPending,
  recoveryRecordReadable,
) {
  if (publishedPackages.length === 0 && skippedPending.length === 0) return null;
  if (recoveryRecordReadable) {
    return writeRecoveryRecord(owner, repoName, token, skippedPending, publishedPackages);
  }
  return writeAdditionalRecoveryRecord(owner, repoName, token, skippedPending, publishedPackages);
}
