/**
 * Build /changelogs/* from GitHub Releases (not local CHANGELOG.md).
 *
 * Release tooling (changesets + createGithubReleases: true) publishes one
 * Release per package version with clean markdown from
 * scripts/changelog-github-mesh.mjs. Historical aggregate `release-*` bodies
 * are split on `## name@version`. Old per-package `@name@version` Releases
 * are included as-is.
 *
 * Requires network + GITHUB_TOKEN/GH_TOKEN (GitHub caps unauthenticated
 * list results at 1000). Tests may set MESH_CHANGELOG_RELEASES_FIXTURE to a
 * JSON file of { tag_name, body, published_at, html_url, draft? }[].
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const websiteRoot = join(__dirname, '..');
const packagesDir = join(websiteRoot, '..', 'packages');
const defaultGeneratedDir = join(websiteRoot, 'src/generated/changelogs');
const defaultManifestPath = join(websiteRoot, 'src/generated/changelogs-manifest.json');
const REPO = process.env.MESH_CHANGELOG_GITHUB_REPO || 'ardatan/graphql-mesh';
const API = `https://api.github.com/repos/${REPO}/releases`;

/**
 * Light cleanup of historical Release bodies (escaped brackets from older
 * aggregate generators). New Releases from changelog-github-mesh need none.
 * @param {string} markdown
 */
export function normalizeReleaseMarkdown(markdown) {
  return String(markdown)
    .replace(/\\+([\[\]])/g, '$1')
    .replace(/^- {2,}/gm, '- ')
    .trim();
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
export function splitAggregateReleaseBody(body) {
  const text = normalizeReleaseMarkdown(body);
  const heading = /^## (.+)@([^@\s]+)\s*$/gm;
  /** @type {{ name: string, version: string, start: number, headingEnd: number }[]} */
  const hits = [];
  let m;
  while ((m = heading.exec(text))) {
    hits.push({
      name: m[1],
      version: m[2],
      start: m.index,
      headingEnd: m.index + m[0].length,
    });
  }
  return hits.map((hit, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].start : text.length;
    return {
      name: hit.name,
      version: hit.version,
      content: text.slice(hit.headingEnd, end).trim(),
    };
  });
}

/**
 * @param {string} a
 * @param {string} b
 */
function compareVersionsDesc(a, b) {
  const pa = a.split(/[.-]/).map(x => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = b.split(/[.-]/).map(x => (/^\d+$/.test(x) ? Number(x) : x));
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return y - x;
      continue;
    }
    const sx = String(x);
    const sy = String(y);
    if (sx !== sy) return sx < sy ? 1 : -1;
  }
  return 0;
}

/**
 * @typedef {{ slug: string, name: string, packageDir: string }} PackageRow
 */

/**
 * @param {string} packagesRoot
 * @returns {PackageRow[]}
 */
export function listChangelogPackages(packagesRoot) {
  /** @type {PackageRow[]} */
  const entries = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
      const packageDir = join(dir, entry.name);
      const manifest = join(packageDir, 'package.json');
      if (existsSync(manifest)) {
        const { name, private: isPrivate } = JSON.parse(readFileSync(manifest, 'utf8'));
        if (name && !isPrivate) {
          const slug = relative(packagesRoot, packageDir).replace(/\\/g, '/');
          entries.push({ slug, name, packageDir });
        }
      }
      walk(packageDir);
    }
  };
  walk(packagesRoot);
  return entries.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * @returns {Promise<{ tag_name: string, body: string | null, published_at: string, html_url: string, draft: boolean }[]>}
 */
export async function fetchGithubReleases() {
  const fixture = process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
  if (fixture) {
    return JSON.parse(readFileSync(fixture, 'utf8')).map(r => ({
      ...r,
      draft: Boolean(r.draft),
    }));
  }

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) {
    throw new Error(
      'collect-changelogs requires GITHUB_TOKEN or GH_TOKEN (GitHub returns HTTP 422 after 1000 unauthenticated list results). ' +
        'Set a token, or MESH_CHANGELOG_RELEASES_FIXTURE for offline/tests.',
    );
  }

  /** @type {{ tag_name: string, body: string | null, published_at: string, html_url: string, draft: boolean }[]} */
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

/**
 * @param {{ tag_name: string, body: string | null, published_at: string, html_url: string, draft?: boolean }[]} releases
 * @returns {Map<string, { version: string, content: string, publishedAt: string, htmlUrl: string }[]>}
 */
export function releasesByPackageName(releases) {
  /** @type {Map<string, { version: string, content: string, publishedAt: string, htmlUrl: string }[]>} */
  const map = new Map();
  const push = (name, version, content, publishedAt, htmlUrl) => {
    if (!name || !version || !content.trim()) return;
    const list = map.get(name) ?? [];
    list.push({
      version,
      content: normalizeReleaseMarkdown(content),
      publishedAt,
      htmlUrl,
    });
    map.set(name, list);
  };

  for (const release of releases) {
    if (release.draft) continue;
    const body = release.body || '';
    const tag = release.tag_name;
    if (tag.startsWith('release-')) {
      for (const section of splitAggregateReleaseBody(body)) {
        push(
          section.name,
          section.version,
          section.content,
          release.published_at,
          release.html_url,
        );
      }
      continue;
    }
    const parsed = parsePackageTag(tag);
    if (parsed) {
      push(parsed.name, parsed.version, body, release.published_at, release.html_url);
    }
  }

  for (const [name, list] of map) {
    list.sort((a, b) => {
      const t = Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      if (t !== 0) return t;
      return compareVersionsDesc(a.version, b.version);
    });
    const seen = new Set();
    const deduped = [];
    for (const row of list) {
      if (seen.has(row.version)) continue;
      seen.add(row.version);
      deduped.push(row);
    }
    deduped.sort((a, b) => compareVersionsDesc(a.version, b.version));
    map.set(name, deduped);
  }
  return map;
}

/**
 * @param {{ version: string, content: string, htmlUrl: string }[]} versions
 */
export function assemblePackageChangelog(versions) {
  if (!versions.length) return '';
  return versions
    .map(v => {
      const content = v.content.replace(/^\s*## .+\n+/, '').trim();
      return [`## ${v.version}`, '', content].join('\n');
    })
    .join('\n\n')
    .trim();
}

/**
 * @param {string} packagesRoot
 * @param {{ generatedDir?: string, manifestPath?: string, bodyPathBase?: string }} [paths]
 */
export async function collectChangelogs(packagesRoot = packagesDir, paths = {}) {
  const outDir = paths.generatedDir ?? defaultGeneratedDir;
  const outManifest = paths.manifestPath ?? defaultManifestPath;
  const bodyPathBase = paths.bodyPathBase ?? websiteRoot;

  const packages = listChangelogPackages(packagesRoot);
  const releases = await fetchGithubReleases();
  const byName = releasesByPackageName(releases);

  /** @type {{ slug: string, name: string, bodyPath: string, releaseCount: number }[]} */
  const entries = [];

  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  for (const pkg of packages) {
    const versions = byName.get(pkg.name) ?? [];
    const body =
      assemblePackageChangelog(versions) || 'No GitHub Releases found for this package yet.';
    const bodyPath = join(outDir, `${pkg.slug}.md`);
    mkdirSync(dirname(bodyPath), { recursive: true });
    writeFileSync(bodyPath, `${body}\n`);
    entries.push({
      slug: pkg.slug,
      name: pkg.name,
      bodyPath: relative(bodyPathBase, bodyPath).replace(/\\/g, '/'),
      releaseCount: versions.length,
    });
  }

  mkdirSync(dirname(outManifest), { recursive: true });
  writeFileSync(
    outManifest,
    `${JSON.stringify(
      {
        source: 'github-releases',
        repo: REPO,
        releaseCount: releases.length,
        entries: entries.map(({ slug, name, bodyPath, releaseCount: n }) => ({
          slug,
          name,
          bodyPath,
          releaseCount: n,
        })),
      },
      null,
      2,
    )}\n`,
  );

  return {
    count: entries.length,
    entries,
    releaseCount: releases.length,
    generatedDir: outDir,
    manifestPath: outManifest,
  };
}

async function main() {
  if (!existsSync(packagesDir)) {
    throw new Error(`packages/ not found next to website/ (expected ${packagesDir})`);
  }
  const { count, releaseCount } = await collectChangelogs(packagesDir);
  console.log(
    `Wrote ${count} changelog pages from ${releaseCount} GitHub Releases → src/generated/changelogs/`,
  );
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
