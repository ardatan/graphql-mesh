/**
 * Build /changelogs from dated GitHub Releases (`release-*` tags).
 *
 * Release tooling publishes aggregate Releases (createGithubReleases:
 * aggregate, or Mesh's clipped creator). Bodies are package sections under
 * `## name@version`. Per-package `@name@version` Releases are ignored for
 * the site. Dated aggregates appear on /changelogs. Package pages list the
 * dated releases that still have a visible section for that package.
 *
 * Requires network + GITHUB_TOKEN/GH_TOKEN (GitHub caps unauthenticated
 * list results at 1000). Tests may set MESH_CHANGELOG_RELEASES_FIXTURE to a
 * JSON file of { tag_name, name?, body, published_at, html_url, draft? }[].
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const websiteRoot = join(__dirname, '..');
const defaultGeneratedDir = join(websiteRoot, 'src/generated/changelogs');
const defaultManifestPath = join(websiteRoot, 'src/generated/changelogs-manifest.json');
const defaultPackagesRoot = join(websiteRoot, '..', 'packages');
const REPO = process.env.MESH_CHANGELOG_GITHUB_REPO || 'ardatan/graphql-mesh';
const API = `https://api.github.com/repos/${REPO}/releases`;

/**
 * Light cleanup of historical Release bodies (escaped brackets from older
 * aggregate generators). New Releases from changelog-github-mesh need none.
 * @param {string} markdown
 */
export function normalizeReleaseMarkdown(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const protectedLine = lines.map(() => false);
  const state = createFenceScan();
  let previousBlank = true;
  let previousIndentedCode = false;
  let previousHeading = false;
  for (let i = 0; i < lines.length; i++) {
    const wasInFence = state.openFence != null;
    const listIndentBefore = state.listIndent;
    advanceFenceScan(state, lines[i]);
    const blank = lines[i].trim() === '';
    // Indented code cannot interrupt a paragraph. A heading is not a
    // paragraph, so a code block may follow it with or without a blank line.
    // A four-column line after paragraph text is a continuation, including
    // inside a list item where code must reach the list content indent plus
    // four columns.
    const threshold = (listIndentBefore == null ? 0 : listIndentBefore) + 4;
    const indentedCode =
      !blank &&
      leadingIndentColumns(lines[i]) >= threshold &&
      (previousBlank || previousIndentedCode || previousHeading);
    // A line that ends a list-scoped fence is reprocessed outside the fence.
    protectedLine[i] =
      (wasInFence && state.openFence != null) || indentedCode || (blank && previousIndentedCode);
    previousIndentedCode = indentedCode || (blank && previousIndentedCode);
    previousHeading = !blank && !indentedCode && isAtxHeadingLine(lines[i]);
    previousBlank = blank;
  }
  /** @type {number | null} */
  let openSpan = null;
  const cleaned = lines.map((line, lineIndex) => {
    if (protectedLine[lineIndex]) return line;
    if (openSpan != null) {
      const closed = findInlineCodeCloser(lines, protectedLine, lineIndex, 0, openSpan);
      if (!closed || closed.line !== lineIndex) return line;
      const n = openSpan;
      openSpan = null;
      const rest = replaceOutsideInlineCode(
        lines,
        protectedLine,
        lineIndex,
        text => text.replace(/\\+([\[\]])/g, '$1'),
        closed.col + n,
      );
      openSpan = rest.openSpan;
      return line.slice(0, closed.col + n) + rest.text;
    }
    const replaced = replaceOutsideInlineCode(lines, protectedLine, lineIndex, text =>
      text.replace(/\\+([\[\]])/g, '$1'),
    );
    openSpan = replaced.openSpan;
    return replaced.text.replace(/^- {2,}/, '- ');
  });
  // Drop surrounding blank lines without stripping the first line's indent.
  return cleaned
    .join('\n')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
}

/**
 * Apply a historical cleanup outside Markdown inline code spans.
 * A span may close on a later line. An unclosed span stays literal text.
 * @param {string[]} lines
 * @param {boolean[]} protectedLine
 * @param {number} lineIndex
 * @param {(text: string) => string} replacer
 */
function replaceOutsideInlineCode(lines, protectedLine, lineIndex, replacer, start = 0) {
  const line = lines[lineIndex];
  let out = '';
  let i = start;
  /** @type {number | null} */
  let openSpan = null;
  while (i < line.length) {
    if (line[i] !== '`') {
      let j = i + 1;
      while (j < line.length && line[j] !== '`') j += 1;
      out += replacer(line.slice(i, j));
      i = j;
      continue;
    }
    let n = 1;
    while (line[i + n] === '`') n += 1;
    const closed = findInlineCodeCloser(lines, protectedLine, lineIndex, i + n, n);
    if (!closed) {
      out += replacer(line.slice(i));
      break;
    }
    if (closed.line === lineIndex) {
      out += line.slice(i, closed.col + n);
      i = closed.col + n;
      continue;
    }
    // The closer is on a later line. Leave this line's span text unchanged.
    out += line.slice(i);
    openSpan = n;
    break;
  }
  return { text: out, openSpan };
}

/**
 * @param {string[]} lines
 * @param {boolean[]} protectedLine
 * @param {number} startLine
 * @param {number} startCol
 * @param {number} n
 * @returns {{ line: number, col: number } | null}
 */
function findInlineCodeCloser(lines, protectedLine, startLine, startCol, n) {
  for (let lineIndex = startLine; lineIndex < lines.length; lineIndex++) {
    if (lineIndex !== startLine && protectedLine[lineIndex]) return null;
    const line = lines[lineIndex];
    let j = lineIndex === startLine ? startCol : 0;
    while (j < line.length) {
      if (line[j] !== '`') {
        j += 1;
        continue;
      }
      let m = 1;
      while (line[j + m] === '`') m += 1;
      if (m === n) return { line: lineIndex, col: j };
      j += m;
    }
  }
  return null;
}

/**
 * @param {string} tag
 * @returns {boolean}
 */
export function isDatedReleaseTag(tag) {
  return typeof tag === 'string' && /^release-\d+$/.test(tag);
}

/**
 * @param {string} tag
 * @returns {{ name: string, version: string } | null}
 */
export function parsePackageTag(tag) {
  const at = tag.lastIndexOf('@');
  if (at <= 0) return null;
  const name = tag.slice(0, at);
  const version = tag.slice(at + 1);
  if (!name || !version || version.includes('/')) return null;
  if (name.startsWith('@') && !name.includes('/')) return null;
  return { name, version };
}

/**
 * Split an aggregate Release body into package version sections.
 * @param {string} body
 * @returns {{ name: string, version: string, content: string }[]}
 */
/**
 * Strip blank lines around a section without removing code indentation.
 * @param {string} content
 */
function trimSectionEdges(content) {
  return String(content)
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
}

/**
 * Package headings that are not inside fenced code.
 * @param {string} text
 * @returns {{ name: string, version: string, heading: string, start: number, headingEnd: number }[]}
 */
function findAggregateSectionHits(text) {
  /** @type {{ name: string, version: string, heading: string, start: number, headingEnd: number }[]} */
  const hits = [];
  const state = createFenceScan();
  let index = 0;
  while (index <= text.length) {
    const newline = text.indexOf('\n', index);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(index, lineEnd).replace(/\r$/, '');
    advanceFenceScan(state, line);
    if (state.openFence == null) {
      const heading = parsePackageSectionHeading(line);
      if (heading) {
        hits.push({
          name: heading.name,
          version: heading.version,
          heading: line.trim(),
          start: index,
          headingEnd: index + line.length,
        });
      }
    }
    if (newline === -1) break;
    index = newline + 1;
  }
  return hits;
}

/**
 * Package section headings are `## name@version` with an npm name and semver.
 * Ordinary headings such as `## Contact support@example.com` are not packages.
 * @param {string} line
 * @returns {{ name: string, version: string } | null}
 */
function parsePackageSectionHeading(line) {
  if (leadingIndentColumns(line) > 3) return null;
  const match =
    /^## ((?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+)@(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$/.exec(
      line,
    );
  if (!match) return null;
  return { name: match[1], version: match[2] };
}

/**
 * True for a leading publisher marker or a historical body that already has
 * package sections. A marker quoted later in the body does not count.
 * @param {string} body
 */
export function isDatedAggregateBody(body) {
  const text = normalizeReleaseMarkdown(body);
  if (!text) return false;
  if (/^<!--\s*mesh-aggregate:[^>\n]*-->/.test(text)) return true;
  return findAggregateSectionHits(text).length > 0;
}

export function splitAggregateReleaseBody(body) {
  const text = normalizeReleaseMarkdown(body);
  const hits = findAggregateSectionHits(text);
  return hits.map((hit, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].start : text.length;
    return {
      name: hit.name,
      version: hit.version,
      content: trimSectionEdges(text.slice(hit.headingEnd, end)),
    };
  });
}

/**
 * @returns {Promise<{ tag_name: string, name: string | null, body: string | null, published_at: string, html_url: string, draft: boolean }[]>}
 */
export async function fetchGithubReleases() {
  const fixture = process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
  if (fixture) {
    return JSON.parse(readFileSync(fixture, 'utf8')).map(r => ({
      ...r,
      name: r.name ?? null,
      draft: Boolean(r.draft),
    }));
  }

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) {
    // Local `yarn dev` passes --offline-ok so the site can start without a token.
    // Production build still requires a token or an explicit fixture.
    if (process.argv.includes('--offline-ok')) {
      console.warn(
        'collect-changelogs: no GITHUB_TOKEN or MESH_CHANGELOG_RELEASES_FIXTURE; writing an empty offline changelog set.',
      );
      return [];
    }
    throw new Error(
      'collect-changelogs requires GITHUB_TOKEN or GH_TOKEN (GitHub returns HTTP 422 after 1000 unauthenticated list results). ' +
        'Set a token, or MESH_CHANGELOG_RELEASES_FIXTURE for offline/tests.',
    );
  }

  /** @type {{ tag_name: string, name: string | null, body: string | null, published_at: string, html_url: string, draft: boolean }[]} */
  const all = [];
  let page = 1;
  const perPage = 100;

  for (;;) {
    const url = `${API}?per_page=${perPage}&page=${page}`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'graphql-mesh-website-changelogs',
        'X-GitHub-Api-Version': '2022-11-28',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub Releases ${res.status} for ${url}: ${text.slice(0, 200)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const r of batch) {
      all.push({
        tag_name: r.tag_name,
        name: r.name ?? null,
        body: r.body,
        published_at: r.published_at,
        html_url: r.html_url,
        draft: Boolean(r.draft),
      });
    }
    if (batch.length < perPage) break;
    page += 1;
    if (page > 500) throw new Error('GitHub Releases pagination exceeded 500 pages');
  }
  return all;
}

/** Matches scripts/create-aggregate-github-release.mjs truncation notice. */
export const RELEASE_BODY_TRUNCATION_MARKER =
  'Release notes truncated to fit GitHub’s 125000-character limit';

/** Complete producer footer written by clipReleaseBody. */
export const RELEASE_BODY_TRUNCATION_FOOTER =
  '_Release notes truncated to fit GitHub’s 125000-character limit. See package CHANGELOG.md files for the full text._';

/**
 * True when the complete producer footer is the end of the body and outside code.
 * A quoted marker inside a fence is not a clipped release.
 * @param {string} body
 */
export function hasReleaseTruncationFooter(body) {
  const text = String(body).replace(/\s+$/, '');
  if (!text.endsWith(RELEASE_BODY_TRUNCATION_FOOTER)) return false;
  const footerAt = text.length - RELEASE_BODY_TRUNCATION_FOOTER.length;
  const lineStart = text.lastIndexOf('\n', footerAt - 1) + 1;
  if (lineStart !== footerAt) return false;
  const state = createFenceScan();
  let index = 0;
  while (index < footerAt) {
    const newline = text.indexOf('\n', index);
    const lineEnd = newline === -1 || newline > footerAt ? footerAt : newline;
    const line = text.slice(index, lineEnd).replace(/\r$/, '');
    if (index >= footerAt) break;
    advanceFenceScan(state, line);
    if (newline === -1 || newline >= footerAt) break;
    index = newline + 1;
  }
  return state.openFence == null;
}

/** Shown when every package section is an auto "Updated dependencies" republish. */
export const DEPENDENCY_ONLY_RELEASE_NOTE = 'This release only contains dependency bumps.';

/**
 * @param {string} line
 * @returns {number}
 */
function isAtxHeadingLine(line) {
  if (leadingIndentColumns(line) > 3) return false;
  return /^#{1,6}(?:[ \t]|$)/.test(line.replace(/^[ \t]*/, ''));
}

function leadingIndentColumns(line) {
  const m = /^[ \t]*/.exec(line);
  let cols = 0;
  for (const ch of m ? m[0] : '') {
    if (ch === '\t') cols += 4 - (cols % 4);
    else cols += 1;
  }
  return cols;
}

/**
 * @param {string} line
 * @param {number} [maxIndent]
 * @returns {{ char: string, len: number, infoEmpty: boolean } | null}
 */
function parseFenceLine(line, maxIndent = 3) {
  if (leadingIndentColumns(line) > maxIndent) return null;
  const trimmed = line.replace(/^[ \t]*/, '');
  const fence = /^(```+|~~~+)(.*)$/.exec(trimmed);
  if (!fence) return null;
  const char = fence[1][0];
  const infoEmpty = /^\s*$/.test(fence[2]);
  if (char === '`' && !infoEmpty && fence[2].includes('`')) return null;
  return { char, len: fence[1].length, infoEmpty };
}

/**
 * @returns {{
 *   openFence: { char: string, len: number, maxCloseIndent: number, listIndent: number | null } | null,
 *   listIndent: number | null,
 *   listStack: { markerIndent: number, contentIndent: number }[],
 * }}
 */
function createFenceScan() {
  return { openFence: null, listIndent: null, listStack: [] };
}

/**
 * @param {string} line
 * @param {number | null} currentListIndent
 */
function listItemMarker(line, currentListIndent = null) {
  const match = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/.exec(line);
  if (!match) return null;
  let markerIndent = 0;
  for (const ch of match[1]) markerIndent += ch === '\t' ? 4 - (markerIndent % 4) : 1;
  const maxMarkerIndent = currentListIndent == null ? 3 : currentListIndent + 3;
  if (markerIndent > maxMarkerIndent) return null;
  let contentIndent = markerIndent;
  for (const ch of match[0].slice(match[1].length)) {
    contentIndent += ch === '\t' ? 4 - (contentIndent % 4) : 1;
  }
  return { markerIndent, contentIndent };
}

/**
 * Track list-relative fences. A four-space top-level line is indented code.
 * @param {ReturnType<typeof createFenceScan>} state
 * @param {string} line
 */
function advanceFenceScan(state, line) {
  const blank = line.trim() === '';
  const indent = leadingIndentColumns(line);
  const popListsBelow = contentIndent => {
    while (
      state.listStack.length &&
      contentIndent < state.listStack[state.listStack.length - 1].contentIndent
    ) {
      state.listStack.pop();
    }
    state.listIndent = state.listStack.length
      ? state.listStack[state.listStack.length - 1].contentIndent
      : null;
  };

  if (state.openFence) {
    if (state.openFence.listIndent != null && !blank && indent < state.openFence.listIndent) {
      state.openFence = null;
      popListsBelow(indent);
    } else {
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
    // indent. A marker between those indents is a sibling, not a nested item.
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
    state.listIndent = item.contentIndent;
  } else if (!blank) {
    popListsBelow(indent);
  }

  const maxIndent = state.listIndent == null ? 3 : state.listIndent + 3;
  const fence = parseFenceLine(line, maxIndent);
  if (!fence) return;
  state.openFence = {
    char: fence.char,
    len: fence.len,
    maxCloseIndent: maxIndent,
    listIndent: state.listIndent,
  };
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isUpdatedDependenciesItem(line) {
  return leadingIndentColumns(line) <= 3 && /^- Updated dependencies(?:\s|:|\[|$)/.test(line);
}

/**
 * Future changelog-github-mesh dialect: `#### Updated dependencies`.
 * Indented code (indent >= 4) is not a heading.
 * @param {string} line
 * @returns {number | null} heading level, or null
 */
function updatedDependenciesHeadingLevel(line) {
  if (leadingIndentColumns(line) > 3) return null;
  const m = /^(#{2,4})\s+Updated dependencies\s*$/.exec(line.trim());
  return m ? m[1].length : null;
}

/**
 * Generated blocks are an optional commit/PR meta line plus dependency bullets.
 * Authored prose under the same heading stays.
 * @param {string[]} lines
 */
function isGeneratedDependencyBlock(lines) {
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i >= lines.length) return false;
  const meta = lines[i].trim();
  const looksLikeMeta =
    !meta.startsWith('- ') &&
    (/\[(?:\\?`)?[^\]]+\]\([^)]+\)/.test(meta) || /`[0-9a-f]{7,}`/.test(meta));
  if (looksLikeMeta) {
    i += 1;
    while (i < lines.length && lines[i].trim() === '') i += 1;
  }
  let bullets = 0;
  for (; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^- `[^`]+@[^`]+`$/.test(trimmed) || /^- \S+@\S+$/.test(trimmed)) {
      bullets += 1;
      continue;
    }
    return false;
  }
  return bullets > 0;
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isStructuralChangesHeading(line) {
  return (
    leadingIndentColumns(line) <= 3 && /^###\s+(?:Major|Minor|Patch) Changes\s*$/.test(line.trim())
  );
}

/**
 * Drop auto-generated "Updated dependencies" blocks. Keeps changeset prose,
 * Dependabot "dependencies updates", Added/Removed dependency lines, and
 * fenced or indented code examples.
 * @param {string} markdown
 */
export function stripUpdatedDependencies(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  /** @type {string[]} */
  const out = [];
  const state = createFenceScan();
  let removedDependencyBlock = false;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    let advanced = false;
    if (state.openFence) {
      const open = state.openFence;
      advanceFenceScan(state, line);
      advanced = true;
      if (state.openFence) {
        out.push(line);
        i += 1;
        continue;
      }
      const closer = parseFenceLine(line, open.maxCloseIndent);
      if (closer && closer.infoEmpty && closer.char === open.char && closer.len >= open.len) {
        out.push(line);
        i += 1;
        continue;
      }
    }
    const fenceState = createFenceScan();
    fenceState.listIndent = state.listIndent;
    fenceState.listStack = state.listStack.map(item => ({ ...item }));
    advanceFenceScan(fenceState, line);
    if (fenceState.openFence) {
      state.listIndent = fenceState.listIndent;
      state.listStack = fenceState.listStack;
      state.openFence = fenceState.openFence;
      out.push(line);
      i += 1;
      continue;
    }
    if (!advanced) advanceFenceScan(state, line);
    if (leadingIndentColumns(line) >= 4) {
      out.push(line);
      i += 1;
      continue;
    }
    const headingLevel = updatedDependenciesHeadingLevel(line);
    if (headingLevel != null) {
      let end = i + 1;
      while (end < lines.length) {
        const probe = createFenceScan();
        probe.listIndent = state.listIndent;
        probe.listStack = state.listStack.map(item => ({ ...item }));
        advanceFenceScan(probe, lines[end]);
        if (probe.openFence || leadingIndentColumns(lines[end]) >= 4) break;
        const nextHeading = /^(#{1,6})\s+/.exec(lines[end]);
        if (nextHeading && nextHeading[1].length <= headingLevel) break;
        end += 1;
      }
      if (isGeneratedDependencyBlock(lines.slice(i + 1, end))) {
        removedDependencyBlock = true;
        i = end;
        continue;
      }
    }
    if (isUpdatedDependenciesItem(line)) {
      let end = i + 1;
      while (end < lines.length && /^[ \t]/.test(lines[end]) && lines[end].trim() !== '') {
        end += 1;
      }
      // Authored bullets such as "- Updated dependencies to support the new API."
      // stay unless a generated version list follows.
      if (isGeneratedDependencyBlock(lines.slice(i + 1, end))) {
        removedDependencyBlock = true;
        i = end;
        continue;
      }
    }
    out.push(line);
    i += 1;
  }
  const stripped = out.join('\n');
  const cleaned = removedDependencyBlock ? dropEmptyStructuralHeadings(stripped) : stripped;
  return cleaned.replace(/^\n+/, '').replace(/\n+$/, '');
}

/**
 * Drop `### Major/Minor/Patch Changes` headings left empty by dependency removal.
 * Substantive note headings stay.
 * @param {string} markdown
 */
function dropEmptyStructuralHeadings(markdown) {
  const lines = markdown.split(/\r?\n/);
  /** @type {string[]} */
  const kept = [];
  const state = createFenceScan();
  for (let i = 0; i < lines.length; i++) {
    const wasInFence = state.openFence != null;
    advanceFenceScan(state, lines[i]);
    if ((wasInFence && state.openFence != null) || !isStructuralChangesHeading(lines[i])) {
      kept.push(lines[i]);
      continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    const next = j < lines.length ? /^(#{1,6})\s+\S/.exec(lines[j]) : null;
    if (j >= lines.length || (next && next[1].length <= 3)) {
      continue;
    }
    kept.push(lines[i]);
  }
  return kept.join('\n');
}

/**
 * @param {string} content
 */
export function sectionHasReleaseNotes(content) {
  return String(content)
    .split(/\r?\n/)
    .some(line => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (isStructuralChangesHeading(line)) return false;
      return true;
    });
}

/**
 * Website-only presentation filter. GitHub Release bodies stay complete.
 * @param {string} body
 * @returns {string}
 */
export function filterReleaseMarkdownForSite(body) {
  let text = normalizeReleaseMarkdown(body);
  if (!text) return '';
  let truncation = '';
  if (hasReleaseTruncationFooter(text)) {
    const footerAt = text.lastIndexOf(RELEASE_BODY_TRUNCATION_FOOTER);
    const cut = text.lastIndexOf('\n---', footerAt);
    truncation = (cut >= 0 ? text.slice(cut) : text.slice(footerAt)).trim();
    text = (cut >= 0 ? text.slice(0, cut) : text.slice(0, footerAt)).trimEnd();
  }
  const hits = findAggregateSectionHits(text);
  if (hits.length === 0) {
    const stripped = stripUpdatedDependencies(text);
    const visible = sectionHasReleaseNotes(stripped) ? stripped : DEPENDENCY_ONLY_RELEASE_NOTE;
    return truncation ? `${visible}\n\n${truncation}` : visible;
  }

  const preamble = text.slice(0, hits[0].start).trim();
  /** @type {string[]} */
  const kept = [];
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].start : text.length;
    const content = text.slice(hits[i].headingEnd, end);
    const filtered = trimSectionEdges(stripUpdatedDependencies(content));
    if (sectionHasReleaseNotes(filtered)) {
      kept.push(`${hits[i].heading}\n\n${filtered}`);
    }
  }

  const parts = [];
  if (preamble) parts.push(preamble);
  if (kept.length === 0) {
    parts.push(DEPENDENCY_ONLY_RELEASE_NOTE);
  } else {
    parts.push(...kept);
  }
  if (truncation) parts.push(truncation);
  return parts.join('\n\n').trim();
}

/**
 * Count package sections that remain after the website filter.
 * Clipped releases still set packageCountClipped from the producer marker
 * or truncation notice.
 * @param {string} body
 * @returns {{ packageCount: number, packageCountClipped: boolean }}
 */
export function packageCountFromReleaseBody(body) {
  const text = normalizeReleaseMarkdown(body);
  const original = splitAggregateReleaseBody(text);
  const filtered = filterReleaseMarkdownForSite(text);
  const remaining =
    filtered === DEPENDENCY_ONLY_RELEASE_NOTE
      ? 0
      : new Set(splitAggregateReleaseBody(filtered).map(section => section.name)).size;
  const marker = text.match(/<!--\s*mesh-aggregate:([^>]*?)\s*-->/);
  let listed = 0;
  if (marker) {
    listed = marker[1]
      .split(',')
      .map(s => s.trim())
      .filter(Boolean).length;
  }
  const clipped = hasReleaseTruncationFooter(text) || (listed > 0 && original.length < listed);
  if (original.length === 0 && remaining === 0) {
    return { packageCount: 1, packageCountClipped: clipped };
  }
  return { packageCount: remaining, packageCountClipped: clipped };
}

/**
 * Keep only dated aggregate Releases for the website timeline.
 * @param {{ tag_name: string, name?: string | null, body: string | null, published_at: string, html_url: string, draft?: boolean }[]} releases
 * @returns {{ slug: string, tag: string, title: string, publishedAt: string, htmlUrl: string, body: string, packageCount: number, packageCountClipped: boolean }[]}
 */
export function datedReleasesForSite(releases) {
  /** @type {{ slug: string, tag: string, title: string, publishedAt: string, htmlUrl: string, body: string, packageCount: number, packageCountClipped: boolean }[]} */
  const rows = [];
  for (const release of releases) {
    if (release.draft) continue;
    const tag = release.tag_name;
    if (!isDatedReleaseTag(tag)) continue;
    const rawBody = normalizeReleaseMarkdown(release.body || '');
    if (!rawBody || !isDatedAggregateBody(rawBody)) continue;
    const body = filterReleaseMarkdownForSite(rawBody);
    const { packageCount, packageCountClipped } = packageCountFromReleaseBody(rawBody);
    rows.push({
      slug: tag,
      tag,
      title: (release.name && String(release.name).trim()) || tag,
      publishedAt: release.published_at,
      htmlUrl: release.html_url,
      body,
      packageCount,
      packageCountClipped,
    });
  }

  rows.sort((a, b) => {
    // Prefer release-<ms> (day / chunk order) over published_at so backfilled
    // historical buckets sort by their day, not by when the Release was created.
    const am = Number(a.tag.slice('release-'.length));
    const bm = Number(b.tag.slice('release-'.length));
    if (Number.isFinite(am) && Number.isFinite(bm) && am !== bm) return bm - am;
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  });
  return rows;
}

/**
 * Public workspace packages and their directory paths under packages/.
 * Directory paths come from the filesystem, not package.json metadata.
 * @param {string} [packagesRoot]
 * @returns {{ name: string, directory: string }[]}
 */
export function listWorkspacePackages(packagesRoot = defaultPackagesRoot) {
  if (!packagesRoot || !existsSync(packagesRoot)) return [];
  /** @type {{ name: string, directory: string }[]} */
  const found = [];
  /** @param {string} dir */
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name !== 'package.json') continue;
      let pkg;
      try {
        pkg = JSON.parse(readFileSync(full, 'utf8'));
      } catch {
        continue;
      }
      if (!pkg?.name || pkg.private) continue;
      const directory = relative(packagesRoot, dir).replace(/\\/g, '/');
      if (!directory || directory === '.') continue;
      found.push({ name: String(pkg.name), directory });
    }
  };
  walk(packagesRoot);
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found;
}

/**
 * @param {string} packageName
 * @returns {string}
 */
export function packageShortName(packageName) {
  const slash = String(packageName).lastIndexOf('/');
  return slash >= 0 ? String(packageName).slice(slash + 1) : String(packageName);
}

/**
 * Markdown for one package from a release body, after the website filter.
 * @param {string} body
 * @param {string} packageName
 * @returns {string}
 */
export function packageReleaseMarkdownForSite(body, packageName) {
  const filtered = filterReleaseMarkdownForSite(body);
  if (!filtered || filtered === DEPENDENCY_ONLY_RELEASE_NOTE) return '';
  return splitAggregateReleaseBody(filtered)
    .filter(section => section.name === packageName)
    .map(section =>
      `## ${section.name}@${section.version}\n\n${section.content}`.replace(/\n+$/, ''),
    )
    .join('\n\n');
}

/**
 * Package pages derived from release headings plus workspace directory paths.
 * Short names resolve only when exactly one known package owns that name.
 * @param {{ tag_name: string, body: string | null, draft?: boolean }[]} releases
 * @param {{ slug: string, body: string }[]} dated
 * @param {{ name: string, directory: string }[]} workspacePackages
 * @returns {{ name: string, slug: string, aliases: string[], releaseSlugs: string[] }[]}
 */
export function buildPackageChangelogIndex(releases, dated, workspacePackages) {
  /** @type {Map<string, string>} */
  const directoryByName = new Map();
  for (const pkg of workspacePackages) directoryByName.set(pkg.name, pkg.directory);

  /** @type {Set<string>} */
  const known = new Set(workspacePackages.map(pkg => pkg.name));
  for (const release of releases) {
    if (release.draft) continue;
    if (!isDatedReleaseTag(release.tag_name)) continue;
    const raw = normalizeReleaseMarkdown(release.body || '');
    if (!raw || !isDatedAggregateBody(raw)) continue;
    for (const section of splitAggregateReleaseBody(raw)) known.add(section.name);
  }

  /** @type {Map<string, string[]>} */
  const visibleByPackage = new Map();
  for (const row of dated) {
    const names =
      row.body === DEPENDENCY_ONLY_RELEASE_NOTE
        ? []
        : [...new Set(splitAggregateReleaseBody(row.body).map(section => section.name))];
    for (const name of names) {
      known.add(name);
      const slugs = visibleByPackage.get(name) ?? [];
      slugs.push(row.slug);
      visibleByPackage.set(name, slugs);
    }
  }

  const names = [...known].sort();
  /** @type {Map<string, Set<string>>} */
  const shortClaims = new Map();
  /** @param {string} token @param {string} name */
  const claim = (token, name) => {
    if (!token || token.includes('/')) return;
    const owners = shortClaims.get(token) ?? new Set();
    owners.add(name);
    shortClaims.set(token, owners);
  };
  for (const name of names) {
    claim(packageShortName(name), name);
    const directory = directoryByName.get(name);
    if (directory) claim(directory.split('/').pop() || '', name);
  }

  /** @param {string} token @returns {string | null} */
  const uniqueOwner = token => {
    const owners = shortClaims.get(token);
    if (!owners || owners.size !== 1) return null;
    return [...owners][0];
  };

  /** @type {Set<string>} */
  const taken = new Set();
  /** @type {{ name: string, slug: string, aliases: string[], releaseSlugs: string[] }[]} */
  const packages = [];

  for (const name of names) {
    const directory = directoryByName.get(name);
    if (!directory) continue;
    taken.add(directory);
    packages.push({
      name,
      slug: directory,
      aliases: [],
      releaseSlugs: visibleByPackage.get(name) ?? [],
    });
  }

  for (const name of names) {
    if (directoryByName.has(name)) continue;
    const short = packageShortName(name);
    const scoped = name.replace(/^@/, '');
    let slug = scoped;
    if (uniqueOwner(short) === name && !taken.has(short) && !/^release-\d+$/.test(short)) {
      slug = short;
    } else if (!name.startsWith('@') && slug === short) {
      // An unscoped fallback equals the short name. Do not claim an ambiguous short name.
      slug = `${short}-unscoped`;
    }
    if (taken.has(slug) || /^release-\d+$/.test(slug) || slug === '__none__') {
      slug = scoped;
      let suffix = 2;
      while (taken.has(slug) || /^release-\d+$/.test(slug) || slug === '__none__') {
        slug = `${scoped}-${suffix}`;
        suffix += 1;
      }
    }
    taken.add(slug);
    packages.push({
      name,
      slug,
      aliases: [],
      releaseSlugs: visibleByPackage.get(name) ?? [],
    });
  }

  /** @type {Map<string, string | null>} */
  const aliasOwner = new Map();
  for (const pkg of packages) {
    /** @type {Set<string>} */
    const candidates = new Set();
    const short = packageShortName(pkg.name);
    if (uniqueOwner(short) === pkg.name) candidates.add(short);
    const directory = directoryByName.get(pkg.name);
    if (directory) {
      const last = directory.split('/').pop() || '';
      if (uniqueOwner(last) === pkg.name) candidates.add(last);
    }
    for (const token of candidates) {
      if (!token || token === pkg.slug || taken.has(token)) continue;
      if (/^release-\d+$/.test(token) || token === '__none__') continue;
      if (aliasOwner.has(token) && aliasOwner.get(token) !== pkg.name) {
        aliasOwner.set(token, null);
        continue;
      }
      aliasOwner.set(token, pkg.name);
    }
  }

  for (const pkg of packages) {
    pkg.aliases = [...aliasOwner.entries()]
      .filter(([, owner]) => owner === pkg.name)
      .map(([token]) => token)
      .sort();
  }

  packages.sort((a, b) => a.slug.localeCompare(b.slug) || a.name.localeCompare(b.name));
  return packages;
}

/**
 * @param {{ slug: string, aliases?: string[] }[]} packages
 * @param {string} slug
 */
export function packageForChangelogSlug(packages, slug) {
  return packages.find(pkg => pkg.slug === slug || (pkg.aliases ?? []).includes(slug));
}

/**
 * @param {string} [packagesRoot] workspace packages directory used for changelog URLs
 * @param {{ generatedDir?: string, manifestPath?: string, bodyPathBase?: string }} [paths]
 */
export async function collectChangelogs(packagesRoot, paths = {}) {
  const outDir = paths.generatedDir ?? defaultGeneratedDir;
  const outManifest = paths.manifestPath ?? defaultManifestPath;
  const bodyPathBase = paths.bodyPathBase ?? websiteRoot;

  const releases = await fetchGithubReleases();
  const dated = datedReleasesForSite(releases);
  const packages = buildPackageChangelogIndex(
    releases,
    dated,
    listWorkspacePackages(packagesRoot || defaultPackagesRoot),
  );

  /** @type {{ slug: string, tag: string, title: string, publishedAt: string, htmlUrl: string, bodyPath: string, packageCount: number, packageCountClipped: boolean }[]} */
  const entries = [];

  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  for (const row of dated) {
    const bodyPath = join(outDir, `${row.slug}.md`);
    writeFileSync(bodyPath, `${row.body}\n`);
    entries.push({
      slug: row.slug,
      tag: row.tag,
      title: row.title,
      publishedAt: row.publishedAt,
      htmlUrl: row.htmlUrl,
      bodyPath: relative(bodyPathBase, bodyPath).replace(/\\/g, '/'),
      packageCount: row.packageCount,
      packageCountClipped: row.packageCountClipped,
    });
  }

  mkdirSync(dirname(outManifest), { recursive: true });
  writeFileSync(
    outManifest,
    `${JSON.stringify(
      {
        source: 'github-releases-dated',
        repo: REPO,
        releaseCount: releases.length,
        datedReleaseCount: entries.length,
        packageCount: packages.length,
        entries,
        packages,
      },
      null,
      2,
    )}\n`,
  );

  return {
    count: entries.length,
    entries,
    packages,
    releaseCount: releases.length,
    generatedDir: outDir,
    manifestPath: outManifest,
  };
}

async function main() {
  const { count, packages, releaseCount } = await collectChangelogs();
  console.log(
    `Wrote ${count} dated changelog pages and ${packages.length} package changelog pages from ${releaseCount} GitHub Releases → src/generated/changelogs/`,
  );
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
