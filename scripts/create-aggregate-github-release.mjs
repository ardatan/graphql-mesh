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
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPackages } from '@manypkg/get-packages';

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

/**
 * True when a Markdown `##` line is a complete package version heading
 * (e.g. `## 1.2.3`, `## 0.1.0-alpha.1`), not a numbered content heading
 * such as `## 1. Upgrade steps`. Indented code examples (indent >= 4) do
 * not count.
 * @param {string} line
 */
export function isChangelogVersionHeading(line) {
  if (leadingIndentColumns(line) > 3) return false;
  const trimmed = line.trim();
  // Semver-like: major.minor(.patch)? with optional prerelease / build.
  return /^##\s+\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\s*$/.test(trimmed);
}

/**
 * Column width of a string; a tab advances to the next multiple of four.
 * @param {string} text
 */
export function indentColumns(text) {
  let cols = 0;
  for (const ch of text) {
    if (ch === '\t') cols += 4 - (cols % 4);
    else cols += 1;
  }
  return cols;
}

/**
 * Count leading spaces; a tab counts as four columns (CommonMark).
 * @param {string} line
 */
export function leadingIndentColumns(line) {
  const m = /^[ \t]*/.exec(line);
  return indentColumns(m ? m[0] : '');
}

/**
 * Parse a CommonMark fence line. Rejects inline code spans such as
 * ```` ```example``` ```` (backtick fence info cannot contain backticks).
 * Indent is not discarded: callers pass the raw line and a max indent.
 * @param {string} line
 * @param {number} [maxIndent]
 * @returns {{ char: string, len: number, infoEmpty: boolean, indent: number } | null}
 */
export function parseFenceLine(line, maxIndent = 3) {
  const indent = leadingIndentColumns(line);
  if (indent > maxIndent) return null;
  const trimmed = line.slice(line.match(/^[ \t]*/)[0].length);
  const fence = /^(```+|~~~+)(.*)$/.exec(trimmed);
  if (!fence) return null;
  const marker = fence[1];
  const rest = fence[2];
  const char = marker[0];
  const len = marker.length;
  const infoEmpty = /^\s*$/.test(rest);
  // Opening backtick fences cannot put backticks in the info string (CommonMark).
  if (char === '`' && !infoEmpty && rest.includes('`')) return null;
  return { char, len, infoEmpty, indent };
}

/**
 * @param {string} line
 * @param {number | null} [currentListIndent]
 * @returns {number | null} content indent of a list item, or null
 */
export function listItemContentIndent(line, currentListIndent = null) {
  return listItemMarker(line, currentListIndent)?.contentIndent ?? null;
}

/**
 * @param {string} line
 * @param {number | null} [currentListIndent]
 * @returns {{ markerIndent: number, contentIndent: number } | null}
 */
export function listItemMarker(line, currentListIndent = null) {
  const m = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/.exec(line);
  if (!m) return null;
  const markerIndent = indentColumns(m[1]);
  // Top-level lists: marker indent 0-3. Nested/continuation: within the
  // current list content indent + 3. Four-space indented code is not a list.
  const maxMarkerIndent = currentListIndent == null ? 3 : currentListIndent + 3;
  if (markerIndent > maxMarkerIndent) return null;
  return { markerIndent, contentIndent: indentColumns(m[0]) };
}

/**
 * Apply one changelog line to fence/list scan state.
 * @param {{
 *   openFence: {
 *     char: string,
 *     len: number,
 *     maxCloseIndent: number,
 *     listIndent: number | null,
 *     indentText: string,
 *   } | null,
 *   listIndent: number | null,
 *   listStack?: { markerIndent: number, contentIndent: number }[],
 * }} state
 * @param {string} line
 */
export function advanceChangelogScan(state, line) {
  const blank = line.trim() === '';
  const indent = leadingIndentColumns(line);
  if (!state.listStack) {
    state.listStack =
      state.listIndent == null ? [] : [{ markerIndent: 0, contentIndent: state.listIndent }];
  }

  const syncListIndent = () => {
    state.listIndent = state.listStack.length
      ? state.listStack[state.listStack.length - 1].contentIndent
      : null;
  };
  const popListsBelow = contentIndent => {
    while (
      state.listStack.length &&
      contentIndent < state.listStack[state.listStack.length - 1].contentIndent
    ) {
      state.listStack.pop();
    }
    syncListIndent();
  };

  if (state.openFence) {
    // List-scoped fences end when their containing list ends. Process the
    // exiting line again as ordinary block context (e.g. a version heading).
    if (state.openFence.listIndent != null && !blank && indent < state.openFence.listIndent) {
      state.openFence = null;
      popListsBelow(indent);
    } else {
      // Closing indent is frozen at open time so fence contents cannot raise it.
      const closer = parseFenceLine(line, state.openFence.maxCloseIndent);
      if (
        closer &&
        closer.infoEmpty &&
        closer.char === state.openFence.char &&
        closer.len >= state.openFence.len
      ) {
        state.openFence = null;
      }
      return;
    }
  }

  const item = listItemMarker(line, state.listIndent);
  if (item != null) {
    // Keep a parent only when the new marker reaches that parent's content
    // indent. A marker between the parent marker and content indent, such as
    // ` - Next` after `- First`, is a sibling.
    while (
      state.listStack.length &&
      item.markerIndent < state.listStack[state.listStack.length - 1].contentIndent
    ) {
      state.listStack.pop();
    }
    const top = state.listStack[state.listStack.length - 1];
    if (top && top.markerIndent === item.markerIndent) {
      state.listStack[state.listStack.length - 1] = item;
    } else {
      state.listStack.push(item);
    }
    syncListIndent();
  } else if (!blank) {
    popListsBelow(indent);
  }

  // Top-level fences: 0-3 spaces. List-item fences: up to content indent + 3.
  const maxIndent = state.listIndent == null ? 3 : state.listIndent + 3;
  const fence = parseFenceLine(line, maxIndent);
  if (!fence) return;
  state.openFence = {
    char: fence.char,
    len: fence.len,
    maxCloseIndent: maxIndent,
    listIndent: state.listIndent,
    indentText: /^[ \t]*/.exec(line)?.[0] ?? '',
  };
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
 * @param {string} changelog
 * @param {string} version
 * @returns {{ content: string } | null}
 */
export function getChangelogEntry(changelog, version) {
  const heading = `## ${version}`;
  const lines = changelog.split(/\r?\n/);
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
  let start = -1;
  // Scan from line 0 so a fenced or indented `## x.y.z` example is not the heading.
  for (let i = 0; i < lines.length; i++) {
    advanceChangelogScan(state, lines[i]);
    if (
      state.openFence == null &&
      state.listIndent == null &&
      leadingIndentColumns(lines[i]) <= 3 &&
      lines[i].trim() === heading
    ) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    advanceChangelogScan(state, lines[i]);
    if (
      state.openFence == null &&
      state.listIndent == null &&
      isChangelogVersionHeading(lines[i])
    ) {
      end = i;
      break;
    }
  }
  return { content: trimBlankEdges(lines.slice(start, end).join('\n')) };
}

/**
 * Drop surrounding blank lines and keep the first content line's indentation.
 * @param {string} content
 */
function trimBlankEdges(content) {
  return String(content)
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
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

function openFenceAtEnd(text) {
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
function fenceCloser(openFence) {
  if (!openFence) return '';
  return `\n${openFence.indentText || ''}${openFence.char.repeat(openFence.len)}`;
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
 * Close a fence that is still open at the end of a changelog entry.
 * @param {string} content
 */
export function closeOpenFence(content) {
  return `${content}${fenceCloser(openFenceAtEnd(content))}`;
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
function githubHeaders(token, extra = {}) {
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
async function githubJson(owner, repoName, token, path, init = {}) {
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
 * @returns {Promise<{ ref: string, object?: { sha?: string } }[]>}
 */
async function listRecoveryRefs(owner, repoName, token) {
  const refs = await githubJson(owner, repoName, token, `/git/matching-refs/${RECOVERY_REF}`);
  if (!Array.isArray(refs)) return [];
  return refs.filter(item => isRecoveryRef(item?.ref) && item?.object?.sha);
}

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {string} commitSha
 * @returns {Promise<{ owned: boolean, packages: { name: string, version: string }[], confirmedPackages: { name: string, version: string }[], confirmed: boolean }>}
 */
async function readRecoveryRecordFromCommit(owner, repoName, token, commitSha) {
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
async function deleteOwnedRecoveryRef(owner, repoName, token, refName, expectedSha) {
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
async function syncRecoveryRecord(owner, repoName, token, packages) {
  const records = await readRecoveryRecords(owner, repoName, token);
  if (packages.length === 0) {
    for (const record of records) {
      await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
    }
    return;
  }
  const written = await writeRecoveryRecord(owner, repoName, token, packages);
  for (const record of records) {
    if (record.name === written.name && record.sha === written.sha) continue;
    await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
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
async function settleRecoveryAfterPublish(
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

/**
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ id: number, body: string | null, draft: boolean, tag_name: string } | undefined} pending
 * @param {{ name: string, version: string }[]} published
 */
async function upsertPendingAggregate(owner, repoName, token, pending, published) {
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
async function deleteRelease(owner, repoName, token, id) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repoName}/releases/${id}`, {
    method: 'DELETE',
    headers: githubHeaders(token),
  });
  if (!res.ok && res.status !== 404) {
    const text = await res.text();
    throw new Error(`GitHub delete pending Release ${res.status}: ${text.slice(0, 200)}`);
  }
}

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
    for (const record of runRecoveryRefs) {
      if (keep && record.name === keep.name && record.sha === keep.sha) continue;
      await deleteOwnedRecoveryRef(owner, repoName, token, record.name, record.sha);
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
  const confirmedKeys = new Set(confirmedRecorded.map(pkg => `${pkg.name}@${pkg.version}`));
  const pendingPackages = unionPublishedPackages(
    pendingPackagesFromReleases(releases),
    recorded,
  ).filter(pkg => !confirmedKeys.has(`${pkg.name}@${pkg.version}`));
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
  const published = unionPublishedPackages(requested, recoverablePending);
  if (published.length === 0) {
    console.log('No published packages; skipping aggregate GitHub Release.');
    await syncPendingDrafts(owner, repoName, token, skippedPending);
    await cleanupRecoveryAfterDrafts(skippedPending);
    return;
  }

  const marker = publishedPackagesMarker(published);
  const runMarker = aggregateRunMarker();
  const existing = releases.find(release => isPublisherAggregateRelease(release, marker));
  if (existing) {
    console.log(
      `Skipping aggregate Release; already published as ${existing.tag_name} (${existing.html_url})`,
    );
    try {
      await confirmPublishedRecovery(published, skippedPending);
    } catch (err) {
      console.error(err);
    }
    await syncPendingDrafts(owner, repoName, token, skippedPending);
    await cleanupRecoveryAfterDrafts(skippedPending);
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
    throw new Error(`GitHub createRelease ${res.status}: ${text.slice(0, 400)}`);
  }
  const created = await res.json();
  console.log(
    `Created aggregate Release ${created.html_url} (${body.length} chars${clipped ? ', clipped' : ''})`,
  );
  try {
    await confirmPublishedRecovery(published, skippedPending);
  } catch (err) {
    console.error(err);
  }
  await syncPendingDrafts(owner, repoName, token, skippedPending);
  await cleanupRecoveryAfterDrafts(skippedPending);
}

/**
 * Keep one pending draft for versions whose notes are still unavailable.
 * Delete every pending draft when nothing remains to recover.
 * @param {string} owner
 * @param {string} repoName
 * @param {string} token
 * @param {{ name: string, version: string }[]} skippedPending
 */
async function syncPendingDrafts(owner, repoName, token, skippedPending) {
  const latest = await listReleases(owner, repoName, token);
  const drafts = pendingAggregateDrafts(latest);
  const confirmedDrafts = confirmedPendingAggregateDrafts(latest);
  if (skippedPending.length === 0) {
    for (const draft of [...drafts, ...confirmedDrafts]) {
      await deleteRelease(owner, repoName, token, draft.id);
    }
    return;
  }
  for (const draft of confirmedDrafts) await deleteRelease(owner, repoName, token, draft.id);
  const [keep, ...extra] = drafts;
  await upsertPendingAggregate(owner, repoName, token, keep, skippedPending);
  for (const draft of extra) await deleteRelease(owner, repoName, token, draft.id);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
