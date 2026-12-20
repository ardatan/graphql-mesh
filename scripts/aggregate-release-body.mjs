import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { advanceChangelogScan, getChangelogEntry } from './aggregate-changelog.mjs';

/** GitHub Release body hard limit. */
export const GITHUB_RELEASE_BODY_LIMIT = 125_000;
/** Leave room for the truncation notice. */
export const GITHUB_RELEASE_BODY_SOFT_LIMIT = 124_500;

/** Visible in clipped bodies; collect-changelogs uses this to mark partial counts. */
export const RELEASE_BODY_TRUNCATION_NOTICE =
  '_Release notes truncated to fit GitHub’s 125000-character limit. See package CHANGELOG.md files for the full text._';

/**
 * Stable marker so reruns with the same published set can skip creating a
 * duplicate dated Release.
 * @param {{ name: string, version: string }[]} published
 */
export function publishedPackagesMarker(published) {
  const key = [...published]
    .map(p => `${p.name}@${p.version}`)
    .sort()
    .join(',');
  return `<!-- mesh-aggregate:${key} -->`;
}

/**
 * Resolve the aggregate Release tag. Overrides must match `release-<digits>`
 * so recovery lookup and the website can recognize the published Release.
 * @param {string | undefined} override
 * @param {number} [now]
 */
export function resolveReleaseTag(override, now = Date.now()) {
  if (override) {
    if (!/^release-\d+$/.test(override)) {
      throw new Error(
        `GITHUB_RELEASE_TAG must match release-<digits> (got ${JSON.stringify(override)})`,
      );
    }
    return override;
  }
  return `release-${now}`;
}

/**
 * @param {string} text
 * @returns {{ char: string, len: number, indentText: string } | null}
 */
/**
 * Last `\n## ` boundary whose heading is outside a fence.
 * @param {string} text
 */
function lastUnfencedSectionBoundary(text) {
  const state = { openFence: null, listIndent: null };
  let last = -1;
  let offset = 0;
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inFence = state.openFence != null;
    if (i > 0 && !inFence && line.startsWith('## ')) last = offset - 1;
    advanceChangelogScan(state, line.replace(/\r$/, ''));
    offset += line.length + (i + 1 < lines.length ? 1 : 0);
  }
  return last;
}

/**
 * @param {string} body
 * @param {number} [limit]
 */
export function clipReleaseBody(body, limit = GITHUB_RELEASE_BODY_SOFT_LIMIT) {
  if (body.length <= limit) {
    return { body, clipped: false };
  }
  const notice = `\n\n---\n\n${RELEASE_BODY_TRUNCATION_NOTICE}\n`;
  const budget = Math.max(0, limit - notice.length);
  let clippedBody = body.slice(0, budget);
  // Prefer cutting on a section boundary when possible. A `## ` line inside
  // an open fence is not a section boundary.
  const lastSection = lastUnfencedSectionBoundary(clippedBody);
  if (lastSection > budget * 0.5) {
    clippedBody = clippedBody.slice(0, lastSection).trimEnd();
  } else {
    clippedBody = clippedBody.trimEnd();
  }
  // Keep the truncation notice outside Markdown. An open fence would swallow it.
  for (let guard = 0; guard < 8; guard++) {
    const closer = fenceCloser(openFenceAtEnd(clippedBody));
    const next = `${clippedBody}${closer}${notice}`;
    if (next.length <= limit) {
      return { body: next, clipped: true };
    }
    const overflow = next.length - limit;
    clippedBody = clippedBody.slice(0, Math.max(0, clippedBody.length - overflow)).trimEnd();
  }
  const closer = fenceCloser(openFenceAtEnd(clippedBody));
  return { body: `${clippedBody}${closer}${notice}`.slice(0, limit), clipped: true };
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
    sections.push(`## ${name}@${version}\n\n${closeOpenFence(entry.content)}`);
  }
  return sections.join('\n\n');
}

/**
 * True when a Release is a Mesh dated aggregate that this publisher wrote for
 * the given published-package marker (tag shape + marker at body start).
 * @param {{ tag_name: string, body: string | null, draft?: boolean }} release
 * @param {string} marker
 */
export function isPublisherAggregateRelease(release, marker) {
  if (release.draft) return false;
  if (!/^release-\d+$/.test(release.tag_name)) return false;
  const body = release.body || '';
  // Publisher always prefixes the body with the marker; require that position
  // so an unrelated Release that merely quotes the marker does not count.
  return body.trimStart().startsWith(marker);
}

export function openFenceAtEnd(text) {
  /** @type {{
   *   openFence: {
   *     char: string,
   *     len: number,
   *     maxCloseIndent: number,
   *     listIndent: number | null,
   *     indentText: string,
   *   } | null,
   *   listIndent: number | null,
   * }} */
  const state = { openFence: null, listIndent: null };
  for (const line of String(text).split(/\r?\n/)) {
    advanceChangelogScan(state, line);
  }
  return state.openFence;
}

/**
 * @param {{ char: string, len: number, indentText?: string } | null} openFence
 */
export function fenceCloser(openFence) {
  if (!openFence) return '';
  return `\n${openFence.indentText || ''}${openFence.char.repeat(openFence.len)}`;
}

/**
 * Close a fence that is still open at the end of a changelog entry.
 * @param {string} content
 */
export function closeOpenFence(content) {
  return `${content}${fenceCloser(openFenceAtEnd(content))}`;
}

/**
 * @param {{ name: string, version: string }[]} published
 */
export function pendingAggregateMarker(published) {
  return publishedPackagesMarker(published).replace('mesh-aggregate:', 'mesh-pending-aggregate:');
}

/**
 * @param {{ name: string, version: string }[]} published
 */
export function confirmedPendingAggregateMarker(published) {
  return pendingAggregateMarker(published).replace(
    'mesh-pending-aggregate:',
    'mesh-pending-aggregate-confirmed:',
  );
}

/**
 * Record that a create request was sent for this tag and package set.
 * @param {string} tag
 * @param {{ name: string, version: string }[]} published
 */
export function attemptedPendingAggregateMarker(tag, published) {
  const key = pendingAggregateMarker(published).slice(
    '<!-- mesh-pending-aggregate:'.length,
    -' -->'.length,
  );
  return `<!-- mesh-pending-aggregate-attempted:${tag}:${key} -->`;
}

/**
 * @param {string | null | undefined} body
 * @returns {{ tag: string, packages: { name: string, version: string }[] } | null}
 */
export function parseAttemptedPendingAggregate(body) {
  const match = /^<!--\s*mesh-pending-aggregate-attempted:(release-\d+):([^>]*?)\s*-->/.exec(
    String(body || '').trimStart(),
  );
  if (!match) return null;
  const packages = match[2]
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(key => {
      const at = key.lastIndexOf('@');
      return { name: key.slice(0, at), version: key.slice(at + 1) };
    })
    .filter(pkg => pkg.name && pkg.version);
  return { tag: match[1], packages };
}

/**
 * @param {string | null | undefined} body
 * @returns {{ name: string, version: string }[] | null}
 */
export function parsePendingAggregateMarker(body) {
  const match = /^<!--\s*mesh-pending-aggregate(?:-confirmed)?:([^>]*?)\s*-->/.exec(
    String(body || '').trimStart(),
  );
  if (!match) return null;
  return match[1]
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(key => {
      const at = key.lastIndexOf('@');
      return { name: key.slice(0, at), version: key.slice(at + 1) };
    })
    .filter(pkg => pkg.name && pkg.version);
}
