import {
  attemptedPendingAggregateDrafts,
  confirmedPendingAggregateDrafts,
  PENDING_AGGREGATE_TAG,
  pendingAggregateDrafts,
} from './aggregate-pending-record.mjs';
import {
  attemptedPendingAggregateMarker,
  confirmedPendingAggregateMarker,
  isPublisherAggregateRelease,
  parseAttemptedPendingAggregate,
  parsePendingAggregateMarker,
  pendingAggregateMarker,
} from './aggregate-release-body.mjs';

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} marker
 * @returns {Promise<{ html_url: string, tag_name: string } | null>}
 */
export async function findReleaseWithMarker(owner, repoName, token, marker) {
  const releases = await listReleases(owner, repoName, token);
  for (const release of releases) {
    if (isPublisherAggregateRelease(release, marker)) {
      return { html_url: release.html_url, tag_name: release.tag_name };
    }
  }
  return null;
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @returns {Promise<{ id: number, html_url: string, tag_name: string, body: string | null, draft: boolean }[]>}
 */
export async function listReleases(owner, repoName, token) {
  /** @type {{ id: number, html_url: string, tag_name: string, body: string | null, draft: boolean }[]} */
  const releases = [];
  // Paginate until exhausted so an old same-publish marker is still found
  // after more than 500 newer Releases exist.
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${owner}/${repoName}/releases?per_page=100&page=${page}`;
    const res = await fetch(url, {
      headers: githubHeaders(token),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub list releases ${res.status}: ${text.slice(0, 200)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) return releases;
    releases.push(...batch);
    if (batch.length < 100) return releases;
  }
}

/**
 * @param {string} token
 * @param {Record<string, string>} [extra]
 */
export function githubHeaders(token, extra = {}) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'graphql-mesh-aggregate-release',
    ...extra,
  };
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} path
 * @param {RequestInit} [init]
 */
export async function githubJson(owner, repoName, token, path, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}${path}`, {
    ...init,
    headers: githubHeaders(token, {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    }),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub ${path} ${res.status}: ${text.slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ id: number, body: string | null, draft: boolean, tag_name: string } | undefined} pending
 * @param {{ name: string, version: string }[]} published
 */
export async function upsertPendingAggregate(owner, repoName, token, pending, published) {
  const body = `${pendingAggregateMarker(published)}\n`;
  if (pending) {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repoName}/releases/${pending.id}`,
      {
        method: 'PATCH',
        headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ body, draft: true, tag_name: PENDING_AGGREGATE_TAG }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub update pending Release ${res.status}: ${text.slice(0, 200)}`);
    }
    return;
  }
  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases`, {
    method: 'POST',
    headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      tag_name: PENDING_AGGREGATE_TAG,
      name: 'Pending Mesh aggregate Release',
      body,
      draft: true,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub create pending Release ${res.status}: ${text.slice(0, 200)}`);
  }
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {number} id
 */
export async function deleteRelease(owner, repoName, token, id) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases/${id}`, {
    method: 'DELETE',
    headers: githubHeaders(token),
  });
  if (!res.ok && res.status !== 404) {
    const text = await res.text();
    throw new Error(`GitHub delete pending Release ${res.status}: ${text.slice(0, 200)}`);
  }
}

/**
 * Keep one pending draft for versions whose notes are still unavailable.
 * Delete every pending draft when nothing remains to recover.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} skippedPending
 */
export async function syncPendingDrafts(owner, repoName, token, skippedPending) {
  const latest = await listReleases(owner, repoName, token);
  const drafts = pendingAggregateDrafts(latest);
  const confirmedDrafts = confirmedPendingAggregateDrafts(latest);
  if (skippedPending.length === 0) {
    for (const draft of drafts) {
      await deleteRelease(owner, repoName, token, draft.id);
    }
    return;
  }
  const [keep, ...extra] = drafts;
  await upsertPendingAggregate(owner, repoName, token, keep, skippedPending);
  for (const draft of extra) await deleteRelease(owner, repoName, token, draft.id);
}

/**
 * Drop confirmed drafts only after recovery refs no longer need them.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 */
export async function deleteConfirmedPendingDrafts(owner, repoName, token) {
  const latest = await listReleases(owner, repoName, token);
  for (const draft of confirmedPendingAggregateDrafts(latest)) {
    await deleteRelease(owner, repoName, token, draft.id);
  }
}

/**
 * Mark the pending draft as an unresolved create attempt before the request.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} tag
 * @param {{ name: string, version: string }[]} published
 */
export async function markPublicationAttempted(owner, repoName, token, tag, published) {
  const body = `${attemptedPendingAggregateMarker(tag, published)}\n`;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases`, {
    method: 'POST',
    headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      tag_name: PENDING_AGGREGATE_TAG,
      name: 'Pending Mesh aggregate Release',
      body,
      draft: true,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub create attempted pending Release ${res.status}: ${text.slice(0, 200)}`);
  }
}

/**
 * True when a draft confirmation already covers every package in this batch.
 * @param {{ body?: string | null }[]} drafts
 * @param {{ name: string, version: string }[]} published
 */
function confirmationCovers(drafts, published) {
  const keys = new Set(
    drafts.flatMap(draft =>
      (parsePendingAggregateMarker(draft.body) || []).map(pkg => `${pkg.name}@${pkg.version}`),
    ),
  );
  return published.every(pkg => keys.has(`${pkg.name}@${pkg.version}`));
}

/**
 * True when GitHub still has the tag created with a dated Release.
 * A missing tag means the create request did not leave a Release behind.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} tag
 */
export async function releaseTagExists(owner, repoName, token, tag) {
  const ref = await githubJson(owner, repoName, token, `/git/ref/tags/${tag}`);
  return Boolean(ref?.object?.sha || ref?.ref);
}

/**
 * Drop one batch's attempted drafts after that batch is confirmed.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} published
 */
export async function deleteAttemptedPendingDrafts(owner, repoName, token, published) {
  const latest = await listReleases(owner, repoName, token);
  const keys = new Set(published.map(pkg => `${pkg.name}@${pkg.version}`));
  for (const draft of attemptedPendingAggregateDrafts(latest)) {
    const packages = parseAttemptedPendingAggregate(draft.body)?.packages || [];
    if (packages.length === 0 || packages.some(pkg => !keys.has(`${pkg.name}@${pkg.version}`))) {
      continue;
    }
    await deleteRelease(owner, repoName, token, draft.id);
  }
}

/**
 * Record publication when the recovery ref cannot be confirmed.
 * Skipped versions stay on a pending draft instead of being replaced.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} published
 * @param {{ name: string, version: string }[]} [skippedPending]
 */
export async function markPublicationConfirmed(
  owner,
  repoName,
  token,
  published,
  skippedPending = [],
) {
  const latest = await listReleases(owner, repoName, token);
  const confirmedBody = `${confirmedPendingAggregateMarker(published)}\n`;
  if (skippedPending.length > 0) {
    const [keep, ...extra] = pendingAggregateDrafts(latest);
    await upsertPendingAggregate(owner, repoName, token, keep, skippedPending);
    for (const draft of extra) await deleteRelease(owner, repoName, token, draft.id);
  }
  const afterAttempted = await listReleases(owner, repoName, token);
  const confirmedDrafts = confirmedPendingAggregateDrafts(afterAttempted);
  const pendingDrafts = pendingAggregateDrafts(afterAttempted);
  if (skippedPending.length > 0 || pendingDrafts.length === 0) {
    if (!confirmationCovers(confirmedDrafts, published)) {
      const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases`, {
        method: 'POST',
        headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tag_name: PENDING_AGGREGATE_TAG,
          name: 'Pending Mesh aggregate Release',
          body: confirmedBody,
          draft: true,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(
          `GitHub create confirmed pending Release ${res.status}: ${text.slice(0, 200)}`,
        );
      }
    }
    await deleteAttemptedPendingDrafts(owner, repoName, token, published);
    return;
  }
  for (const draft of pendingDrafts) {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repoName}/releases/${draft.id}`,
      {
        method: 'PATCH',
        headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ body: confirmedBody, draft: true, tag_name: PENDING_AGGREGATE_TAG }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub confirm pending Release ${res.status}: ${text.slice(0, 200)}`);
    }
  }
  await deleteAttemptedPendingDrafts(owner, repoName, token, published);
}
