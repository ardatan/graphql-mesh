/**
 * Package CHANGELOG.md helpers for /changelogs/* pages.
 * Slug scheme matches the old Guild Mesh site: packages/plugins/jwt → /changelogs/plugins/jwt.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const websiteRoot = join(__dirname, '..');
const packagesDir = join(websiteRoot, '..', 'packages');
const manifestPath = join(websiteRoot, 'src/generated/changelogs-manifest.json');

/** @param {string} markdown */
export function changelogBody(markdown) {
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

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main();
}
