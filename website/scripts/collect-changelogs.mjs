/**
 * Package CHANGELOG.md helpers for /changelogs/* pages.
 * Slug scheme matches the old Guild Mesh site: packages/plugins/jwt → /changelogs/plugins/jwt.
 *
 * Source of truth is each package's CHANGELOG.md — already written by
 * `@changesets/changelog-github` (same dialect as GitHub Release package
 * sections). We do not fetch GitHub Releases (multi-package blobs, network at
 * build, incomplete history). Instead we normalize that markdown so Marked
 * can render nested headings, fences, and lists outside awkward list items.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const websiteRoot = join(__dirname, '..');
const packagesDir = join(websiteRoot, '..', 'packages');
const manifestPath = join(websiteRoot, 'src/generated/changelogs-manifest.json');

const THANKS_LINE = /^(\s*)Thanks (\[@[^\]]+\]\([^)]+\))! - (.*)$/;
const TOP_BULLET = /^- /;
const CHANGE_HEADING = /^### (Major|Minor|Patch) Changes\s*$/;
const SECTION_HEADING = /^#{1,3} /;

/**
 * Strip package H1 and demote release H1s (outside fences).
 * @param {string} markdown
 */
function stripPackageTitle(markdown) {
  const lines = markdown.trim().split('\n');
  if (/^ {0,3}# /.test(lines[0] ?? '') && !/\d+\.\d+/.test(lines[0])) lines.shift();
  let fence = null;
  return lines
    .map(line => {
      const opening = line.match(/^\s*(`{3,}|~{3,})/);
      if (opening) {
        if (fence === null) fence = opening[1];
        else if (line.trim().startsWith(fence)) fence = null;
        return line;
      }
      return fence === null ? line.replace(/^( {0,3})# /, '$1## ') : line;
    })
    .join('\n')
    .trim();
}

/** GitHub Release bodies sometimes escape brackets as `\[`. */
function unescapeReleaseMarkdown(markdown) {
  return markdown.replace(/\\+([\[\]])/g, '$1');
}

/** Remove a fixed leading indent from continuation lines. */
function dedentLines(lines, spaces = 2) {
  const prefix = ' '.repeat(spaces);
  return lines.map(l => (l.startsWith(prefix) ? l.slice(spaces) : l));
}

/**
 * Headings inside a changeset bullet must not compete with version / change-type
 * headings once the entry is lifted out of the list.
 * @param {string[]} lines
 */
function demoteEntryHeadings(lines) {
  let fence = null;
  return lines.map(line => {
    const opening = line.match(/^\s*(`{3,}|~{3,})/);
    if (opening) {
      if (fence === null) fence = opening[1];
      else if (line.trim().startsWith(fence)) fence = null;
      return line;
    }
    if (fence !== null) return line;
    return line.replace(/^( {0,3})(#{1,4}) /, (_, sp, hashes) => `${sp}${hashes}## `);
  });
}

/**
 * Expand one `@changesets/changelog-github` bullet into a page-friendly block.
 * @param {string[]} entryLines raw lines including the leading `- …`
 */
function expandChangesetEntry(entryLines) {
  if (entryLines.length === 0) return '';

  // Dependency-only bumps: keep compact, just tidy whitespace / escapes.
  if (/^- +\s*Updated dependencies\b/.test(entryLines[0])) {
    return dedentLines(
      entryLines.map(l => l.replace(/^- {2,}/, '- ').replace(/^ {4}- {2,}/, '  - ')),
      2,
    )
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const links = [];
  let thanksUser = '';
  let title = '';
  let bodyStart = 0;

  for (let i = 0; i < entryLines.length; i++) {
    const line = entryLines[i];
    const thanks = line.match(THANKS_LINE);
    if (thanks) {
      thanksUser = thanks[2];
      title = thanks[3].trim();
      bodyStart = i + 1;
      for (let j = 0; j < i; j++) {
        const chunk = entryLines[j].replace(/^- /, '').trim();
        for (const m of chunk.matchAll(/\[[^\]]+\]\([^)]+\)/g)) links.push(m[0]);
      }
      break;
    }
  }

  // No Thanks line — leave as a normal list item.
  if (!thanksUser) {
    return entryLines.join('\n');
  }

  let contentLines = entryLines.slice(bodyStart);
  // Soft-wrapped summary after `! -` becomes one heading (first sentence) + optional lead.
  let heading = title.replace(/^#+\s*/, '').trim();
  /** @type {string[]} */
  let lead = [];
  if (!title.startsWith('#') && heading) {
    const summaryParts = [heading];
    let idx = 0;
    for (; idx < contentLines.length; idx++) {
      const l = contentLines[idx];
      if (l.trim() === '') {
        idx++;
        break;
      }
      if (/^\s{0,3}(#{1,6}\s|```|~~~)/.test(l)) break;
      if (/^\s{2}- |\s{2}\* |\s{2}\d+\. /.test(l)) break;
      if (/^\s{2}\S/.test(l)) {
        summaryParts.push(l.trim());
        continue;
      }
      break;
    }
    const fullSummary = summaryParts.join(' ').replace(/\s+/g, ' ').trim();
    const sentence = fullSummary.match(/^(.+?[.!?])(?:\s+|$)([\s\S]*)/);
    if (sentence) {
      heading = sentence[1].trim();
      const rest = sentence[2].trim();
      lead = rest ? [rest] : [];
    } else {
      heading = fullSummary;
    }
    contentLines = contentLines.slice(idx);
  }

  const dedented = demoteEntryHeadings(dedentLines(contentLines, 2));
  while (dedented[0]?.trim() === '') dedented.shift();

  const meta = [...links, `Thanks ${thanksUser}`].join(' · ');
  const parts = [];
  if (heading) parts.push(`#### ${heading}`, '');
  if (meta) parts.push(meta, '');
  if (lead.length) parts.push(lead.join('\n'), '');
  if (dedented.length) parts.push(dedented.join('\n').trimEnd());
  return parts.join('\n').trim();
}

/**
 * Walk markdown and expand top-level changelog-github bullets under change headings.
 * @param {string} markdown
 */
function expandChangesetEntries(markdown) {
  const lines = markdown.split('\n');
  /** @type {string[]} */
  const out = [];
  let i = 0;
  let inChangeSection = false;

  const flushEntry = (/** @type {string[]} */ entry) => {
    if (!entry.length) return;
    const block = expandChangesetEntry(entry);
    if (block) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      out.push(block);
      out.push('');
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    if (CHANGE_HEADING.test(line)) {
      inChangeSection = true;
      out.push(line);
      i++;
      continue;
    }

    if (SECTION_HEADING.test(line) && !CHANGE_HEADING.test(line)) {
      inChangeSection = /^## /.test(line) ? false : inChangeSection;
      // ### something else ends the change bullet region
      if (/^### /.test(line)) inChangeSection = false;
      out.push(line);
      i++;
      continue;
    }

    if (inChangeSection && TOP_BULLET.test(line)) {
      /** @type {string[]} */
      const entry = [line];
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (TOP_BULLET.test(next)) break;
        if (SECTION_HEADING.test(next)) break;
        // Blank line: keep inside entry (changelog-github separates paragraphs with blanks).
        entry.push(next);
        i++;
      }
      // Trim trailing blanks from entry so section spacing stays clean.
      while (entry.length > 1 && entry[entry.length - 1].trim() === '') entry.pop();
      flushEntry(entry);
      continue;
    }

    out.push(line);
    i++;
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Normalize `@changesets/changelog-github` / GitHub Release markdown for the site.
 * @param {string} markdown
 */
export function changelogBody(markdown) {
  return expandChangesetEntries(unescapeReleaseMarkdown(stripPackageTitle(markdown)));
}

/**
 * @typedef {{ slug: string, name: string, packageDir: string, changelogPath: string }} ChangelogEntry
 */

/**
 * @param {string} packagesRoot
 * @returns {ChangelogEntry[]}
 */
export function listChangelogPackages(packagesRoot) {
  /** @type {ChangelogEntry[]} */
  const entries = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
      const packageDir = join(dir, entry.name);
      const changelogPath = join(packageDir, 'CHANGELOG.md');
      const manifest = join(packageDir, 'package.json');
      if (existsSync(changelogPath) && existsSync(manifest)) {
        const { name, private: isPrivate } = JSON.parse(readFileSync(manifest, 'utf8'));
        if (name && !isPrivate) {
          const slug = relative(packagesRoot, packageDir).replace(/\\/g, '/');
          entries.push({ slug, name, packageDir, changelogPath });
        }
      }
      walk(packageDir);
    }
  };
  walk(packagesRoot);
  return entries.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * @param {string} packagesRoot
 * @returns {{ count: number, slugs: string[], entries: ChangelogEntry[] }}
 */
export function collectChangelogs(packagesRoot = packagesDir) {
  const entries = listChangelogPackages(packagesRoot);
  return { count: entries.length, slugs: entries.map(e => e.slug), entries };
}

/** Write a small manifest the App Router page imports at build time. */
function main() {
  if (!existsSync(packagesDir)) {
    throw new Error(`packages/ not found next to website/ (expected ${packagesDir})`);
  }
  const { count, entries } = collectChangelogs(packagesDir);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        packagesDir: relative(websiteRoot, packagesDir).replace(/\\/g, '/'),
        entries: entries.map(({ slug, name, changelogPath }) => ({
          slug,
          name,
          // Path relative to website/ so the page can resolve it at build time.
          changelogPath: relative(websiteRoot, changelogPath).replace(/\\/g, '/'),
        })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Wrote ${count} changelog entries to src/generated/changelogs-manifest.json`);
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main();
}
