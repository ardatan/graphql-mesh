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
 *   GITHUB_RELEASE_TAG — optional tag (default: release-<ms>)
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPackages } from '@manypkg/get-packages';

/** GitHub Release body hard limit. */
export const GITHUB_RELEASE_BODY_LIMIT = 125_000;
/** Leave room for the truncation notice. */
export const GITHUB_RELEASE_BODY_SOFT_LIMIT = 124_500;

/**
 * @param {string} changelog
 * @param {string} version
 * @returns {{ content: string } | null}
 */
export function getChangelogEntry(changelog, version) {
  const heading = `## ${version}`;
  const lines = changelog.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === heading) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (/^##\s+\d/.test(lines[i].trim())) {
      end = i;
      break;
    }
  }
  return { content: lines.slice(start, end).join('\n').trim() };
}

/**
 * @param {string} body
 * @param {number} [limit]
 */
export function clipReleaseBody(body, limit = GITHUB_RELEASE_BODY_SOFT_LIMIT) {
  if (body.length <= limit) {
    return { body, clipped: false };
  }
  const notice =
    '\n\n---\n\n_Release notes truncated to fit GitHub’s 125000-character limit. See package CHANGELOG.md files for the full text._\n';
  const budget = Math.max(0, limit - notice.length);
  let clippedBody = body.slice(0, budget);
  // Prefer cutting on a section boundary when possible.
  const lastSection = clippedBody.lastIndexOf('\n## ');
  if (lastSection > budget * 0.5) {
    clippedBody = clippedBody.slice(0, lastSection).trimEnd();
  } else {
    clippedBody = clippedBody.trimEnd();
  }
  return { body: clippedBody + notice, clipped: true };
}

export function defaultReleaseName(now = new Date()) {
  return now.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * @param {{ name: string, version: string }[]} published
 * @param {Awaited<ReturnType<typeof getPackages>>} workspace
 */
export async function buildAggregateReleaseBody(published, workspace) {
  const byName = new Map(workspace.packages.map(p => [p.packageJson.name, p]));
  const sections = [];
  for (const { name, version } of published) {
    const pkg = byName.get(name);
    if (!pkg) {
      throw new Error(`Published package not found in workspace: ${name}`);
    }
    const changelogPath = join(pkg.dir, 'CHANGELOG.md');
    if (!existsSync(changelogPath)) {
      throw new Error(`CHANGELOG.md missing for ${name}`);
    }
    const changelog = readFileSync(changelogPath, 'utf8');
    const entry = getChangelogEntry(changelog, version);
    if (!entry) {
      throw new Error(`Could not find changelog entry for ${name}@${version}`);
    }
    sections.push(`## ${name}@${version}\n\n${entry.content}`);
  }
  return sections.join('\n\n');
}

export async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) throw new Error('GITHUB_TOKEN or GH_TOKEN is required');

  const raw = process.env.PUBLISHED_PACKAGES || '[]';
  /** @type {{ name: string, version: string }[]} */
  const published = JSON.parse(raw);
  if (!Array.isArray(published) || published.length === 0) {
    console.log('No published packages; skipping aggregate GitHub Release.');
    return;
  }

  const repo = process.env.GITHUB_REPOSITORY || 'ardatan/graphql-mesh';
  const [owner, repoName] = repo.split('/');
  if (!owner || !repoName) throw new Error(`Invalid GITHUB_REPOSITORY: ${repo}`);

  const workspace = await getPackages(process.cwd());
  const fullBody = await buildAggregateReleaseBody(published, workspace);
  const { body, clipped } = clipReleaseBody(fullBody);
  if (body.length > GITHUB_RELEASE_BODY_LIMIT) {
    throw new Error(
      `Clipped body still exceeds GitHub limit (${body.length} > ${GITHUB_RELEASE_BODY_LIMIT})`,
    );
  }
  const name = process.env.GITHUB_RELEASE_NAME || defaultReleaseName();
  const tag_name = process.env.GITHUB_RELEASE_TAG || `release-${Date.now()}`;
  const prerelease = published.every(p => String(p.version).includes('-'));

  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'graphql-mesh-aggregate-release',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      tag_name,
      body,
      draft: false,
      prerelease,
      make_latest: 'true',
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub createRelease ${res.status}: ${text.slice(0, 400)}`);
  }
  const created = await res.json();
  console.log(
    `Created aggregate Release ${created.html_url} (${body.length} chars${clipped ? ', clipped' : ''})`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
