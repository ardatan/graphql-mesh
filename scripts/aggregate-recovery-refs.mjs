import { githubJson } from './aggregate-github-releases.mjs';
import {
  parseRecoveryRecordState,
  RECOVERY_REF,
  recoveryRecordBody,
} from './aggregate-pending-record.mjs';

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} packages
 * @param {boolean} [confirmed]
 * @param {{ name: string, version: string }[]} [confirmedPackages]
 */
async function createRecoveryCommit(
  owner,
  repoName,
  token,
  packages,
  confirmed = false,
  confirmedPackages = [],
) {
  const blob = await githubJson(owner, repoName, token, '/git/blobs', {
    method: 'POST',
    body: JSON.stringify({
      content: recoveryRecordBody(packages, confirmed, confirmedPackages),
      encoding: 'utf-8',
    }),
  });
  const tree = await githubJson(owner, repoName, token, '/git/trees', {
    method: 'POST',
    body: JSON.stringify({
      tree: [{ path: 'pending-aggregate.json', mode: '100644', type: 'blob', sha: blob.sha }],
    }),
  });
  const commit = await githubJson(owner, repoName, token, '/git/commits', {
    method: 'POST',
    body: JSON.stringify({
      message: 'Record pending Mesh aggregate batch',
      tree: tree.sha,
      parents: [],
    }),
  });
  return commit.sha;
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} refName
 * @param {{ name: string, version: string }[]} packages
 */
async function writeRecoveryRecordToRef(
  owner,
  repoName,
  token,
  refName,
  packages,
  confirmed = false,
  confirmedPackages = [],
) {
  const existing = await githubJson(owner, repoName, token, `/git/ref/${refName}`);
  if (existing?.object?.sha) {
    const current = await readRecoveryRecordFromCommit(owner, repoName, token, existing.object.sha);
    if (!current.owned) {
      throw new Error(`Ref ${refName} is not an aggregate recovery record`);
    }
    // GitHub ref updates are not compare-and-swap. Do not force-update a tip
    // that another writer may already have moved.
    const err = new Error(`Ref ${refName} already points at ${existing.object.sha}`);
    err.code = 'RECOVERY_REF_EXISTS';
    throw err;
  }
  const sha = await createRecoveryCommit(
    owner,
    repoName,
    token,
    packages,
    confirmed,
    confirmedPackages,
  );
  const current = await githubJson(owner, repoName, token, `/git/ref/${refName}`);
  if (current?.object?.sha) {
    const err = new Error(`Ref ${refName} moved to ${current.object.sha} before create`);
    err.code = 'RECOVERY_REF_EXISTS';
    throw err;
  }
  try {
    await githubJson(owner, repoName, token, '/git/refs', {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/${refName}`, sha }),
    });
  } catch (err) {
    const again = await githubJson(owner, repoName, token, `/git/ref/${refName}`);
    if (again?.object?.sha) {
      const exists = new Error(`Ref ${refName} already points at ${again.object.sha}`);
      exists.code = 'RECOVERY_REF_EXISTS';
      throw exists;
    }
    throw err;
  }
  return sha;
}

/**
 * Delete a recovery ref only when it still points at the commit that was read
 * and that commit still contains a recovery record.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} refName
 * @param {string} expectedSha
 */
export async function deleteOwnedRecoveryRef(owner, repoName, token, refName, expectedSha) {
  const current = await githubJson(owner, repoName, token, `/git/ref/${refName}`);
  if (!current?.object?.sha || current.object.sha !== expectedSha) return;
  const state = await readRecoveryRecordFromCommit(owner, repoName, token, expectedSha);
  if (!state.owned) return;
  await githubJson(owner, repoName, token, `/git/refs/${refName}`, { method: 'DELETE' });
}

/**
 * @param {unknown} err
 */
function isRecoveryRefExists(err) {
  return Boolean(err && typeof err === 'object' && err.code === 'RECOVERY_REF_EXISTS');
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} packages
 */
export async function writeRecoveryRecord(
  owner,
  repoName,
  token,
  packages,
  confirmedPackages = [],
) {
  try {
    const sha = await writeRecoveryRecordToRef(
      owner,
      repoName,
      token,
      RECOVERY_REF,
      packages,
      false,
      confirmedPackages,
    );
    return { name: RECOVERY_REF, sha };
  } catch (err) {
    if (!isRecoveryRefExists(err)) throw err;
    return writeAdditionalRecoveryRecord(owner, repoName, token, packages, confirmedPackages);
  }
}

/**
 * Record a batch without rewriting a recovery ref that could not be read.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} packages
 * @param {{ name: string, version: string }[]} [confirmedPackages]
 */
export async function writeAdditionalRecoveryRecord(
  owner,
  repoName,
  token,
  packages,
  confirmedPackages = [],
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const refName = `${RECOVERY_REF}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 10)}`;
    try {
      const sha = await writeRecoveryRecordToRef(
        owner,
        repoName,
        token,
        refName,
        packages,
        false,
        confirmedPackages,
      );
      return { name: refName, sha };
    } catch (err) {
      if (attempt === 4) throw err;
    }
  }
  throw new Error('Could not record an additional aggregate recovery ref');
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} packages
 */

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} commitSha
 * @returns {Promise<{ owned: boolean, packages: { name: string, version: string }[], confirmedPackages: { name: string, version: string }[], confirmed: boolean }>}
 */
export async function readRecoveryRecordFromCommit(owner, repoName, token, commitSha) {
  const commit = await githubJson(owner, repoName, token, `/git/commits/${commitSha}`);
  const treeSha = commit?.tree?.sha;
  if (!treeSha) return { owned: false, packages: [], confirmedPackages: [], confirmed: false };
  const tree = await githubJson(owner, repoName, token, `/git/trees/${treeSha}`);
  const entry = (tree?.tree || []).find(item => item.path === 'pending-aggregate.json');
  if (!entry?.sha) return { owned: false, packages: [], confirmedPackages: [], confirmed: false };
  const blob = await githubJson(owner, repoName, token, `/git/blobs/${entry.sha}`);
  const text =
    blob?.encoding === 'base64'
      ? Buffer.from(blob.content || '', 'base64').toString('utf8')
      : String(blob?.content || '');
  const state = parseRecoveryRecordState(text);
  return {
    owned: state.valid,
    packages: state.packages,
    confirmedPackages: state.confirmedPackages,
    confirmed: state.confirmed,
  };
}
