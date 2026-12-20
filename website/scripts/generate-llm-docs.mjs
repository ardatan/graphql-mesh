/**
 * Static-export Mesh docs: write /llms.txt, /llms-full.txt, and /**.md twins into public/.
 * v2 is the agent index; docs (v0) and v1 also get Markdown twins for crawler parity.
 * Run before `next build` / `next dev`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteRoot = path.resolve(__dirname, '..');
const contentRoot = path.join(websiteRoot, 'src/content');
const v2Root = path.join(contentRoot, 'v2');
const skillsRoot = path.join(websiteRoot, 'skills');
const publicRoot = path.join(websiteRoot, 'public');
const siteUrl = (process.env.SITE_URL || 'https://graphql-mesh.dev').replace(/\/$/, '');
const specsLlms = 'https://specs.graphql-mesh.dev/llms.txt';

/** @type {{ id: string, root: string, hrefBase: string }[]} */
const DOC_TREES = [
  { id: 'v2', root: v2Root, hrefBase: '/v2' },
  { id: 'v1', root: path.join(contentRoot, 'v1'), hrefBase: '/v1' },
  { id: 'v0', root: path.join(contentRoot, 'docs'), hrefBase: '/docs' },
];

function readMeta(dir) {
  const metaPath = path.join(dir, '_meta.ts');
  if (!fs.existsSync(metaPath)) return null;
  const src = fs.readFileSync(metaPath, 'utf8');
  // `_meta.ts` is a default-export object of string | { title, ... } | Meta object.
  const match = src.match(/export\s+default\s+(\{[\s\S]*\})\s*;?\s*$/);
  if (!match) return null;
  try {
    // eslint-disable-next-line no-new-func
    return Function(`"use strict"; return (${match[1]})`)();
  } catch {
    return null;
  }
}

function titleOf(metaValue, fallback) {
  if (typeof metaValue === 'string') return metaValue;
  if (metaValue && typeof metaValue === 'object' && typeof metaValue.title === 'string') {
    return metaValue.title;
  }
  return fallback;
}

function listMdxFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('_')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMdxFiles(full));
    else if (entry.name.endsWith('.mdx') || entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function routeFromFile(file, treeRoot, hrefBase) {
  let rel = path.relative(treeRoot, file).replace(/\\/g, '/');
  rel = rel.replace(/\.(mdx|md)$/, '');
  if (rel.endsWith('/index')) rel = rel.slice(0, -'/index'.length);
  if (rel === 'index' || rel === '') return hrefBase;
  return `${hrefBase}/${rel}`;
}

function parseFrontmatter(raw) {
  if (!raw.startsWith('---')) return { data: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: raw };
  const fm = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\s*\n/, '');
  const data = {};
  let key = null;
  let buf = [];
  for (const line of fm.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m && !m[2].startsWith('|') && !/^ {2}/.test(line)) {
      if (key)
        data[key] = buf
          .join(' ')
          .trim()
          .replace(/^["']|["']$/g, '');
      key = m[1];
      buf = [m[2]];
      if (m[2] === '>' || m[2] === '|') buf = [];
    } else if (key) {
      buf.push(line.trim());
    }
  }
  if (key)
    data[key] = buf
      .join(' ')
      .trim()
      .replace(/^["']|["']$/g, '');
  return { data, body };
}

function firstHeading(body) {
  const m = /^#\s+(.+)$/m.exec(body);
  return m ? m[1].trim() : null;
}

function walkNav(dir, hrefBase, meta, treeRoot) {
  const entries = [];
  const order = meta ? Object.keys(meta) : [];
  const seen = new Set();

  const visitKey = key => {
    if (seen.has(key) || key.startsWith('_')) return;
    seen.add(key);
    const childDir = path.join(dir, key);
    const pageFileMdx = path.join(dir, `${key}.mdx`);
    const pageFileMd = path.join(dir, `${key}.md`);
    const pageFile = fs.existsSync(pageFileMdx)
      ? pageFileMdx
      : fs.existsSync(pageFileMd)
        ? pageFileMd
        : null;
    const indexFileMdx = path.join(childDir, 'index.mdx');
    const indexFileMd = path.join(childDir, 'index.md');
    const indexFile = fs.existsSync(indexFileMdx)
      ? indexFileMdx
      : fs.existsSync(indexFileMd)
        ? indexFileMd
        : null;
    const title = titleOf(meta?.[key], key);

    // Nested `_meta` "index" is the section root already registered by the parent key.
    if (key === 'index') {
      if (pageFile) {
        const route = hrefBase;
        entries.push({ route, title, file: pageFile });
      }
      return;
    }

    if (pageFile) {
      entries.push({ route: `${hrefBase}/${key}`, title, file: pageFile });
    } else if (indexFile) {
      entries.push({
        route: `${hrefBase}/${key}`,
        title,
        file: indexFile,
      });
    }

    if (fs.existsSync(childDir) && fs.statSync(childDir).isDirectory()) {
      const childMeta = readMeta(childDir);
      entries.push(...walkNav(childDir, `${hrefBase}/${key}`, childMeta, treeRoot));
    }
  };

  for (const key of order) visitKey(key);

  // Files not listed in _meta. Relative to `dir` (not treeRoot): hrefBase already
  // includes the nested section path, so using treeRoot would double segments
  // (e.g. /v2/guides/migration/guides/migration/from-v0-v1).
  for (const file of listMdxFiles(dir)) {
    const route = routeFromFile(file, dir, hrefBase);
    if (entries.some(e => e.route === route)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const { body } = parseFrontmatter(raw);
    entries.push({ route, title: firstHeading(body) || path.basename(route), file });
  }

  return entries;
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export function rewriteInternalUrl(url, baseUrl = siteUrl, knownRoutes = null) {
  if (!url || !url.startsWith('/') || url.startsWith('//')) return url;
  const base = baseUrl.replace(/\/$/, '');
  let basePath = '';
  try {
    basePath = new URL(base).pathname.replace(/\/$/, '');
  } catch {
    basePath = '';
  }

  const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url);
  if (!m) return url;
  const [, rawPath, query = '', hash = ''] = m;

  let relPath = rawPath;
  if (basePath && (relPath === basePath || relPath.startsWith(`${basePath}/`))) {
    relPath = relPath.slice(basePath.length) || '/';
  }

  const normalized = relPath.length > 1 ? relPath.replace(/\/+$/, '') : relPath;
  const hasExtension = /\/[^/]+\.[a-z0-9]+$/i.test(normalized);
  const isDocTwin =
    !hasExtension &&
    (knownRoutes
      ? knownRoutes.has(normalized)
      : normalized === '/v2' ||
        normalized.startsWith('/v2/') ||
        normalized === '/v1' ||
        normalized.startsWith('/v1/') ||
        normalized === '/docs' ||
        normalized.startsWith('/docs/'));

  if (isDocTwin) {
    return `${base}${normalized}.md${query}${hash}`;
  }

  return `${base}${relPath}${query}${hash}`;
}

function rewriteProseChunk(chunk, baseUrl, knownRoutes) {
  // Priority order:
  // 1. Inline code spans (preserved verbatim so examples like `[a](/v2/foo)` stay untouched)
  // 2. Markdown links/images (allows inline code inside label and single-newline wrapped labels)
  // 3. JSX href="/..." or href='/...' attributes (e.g. <Cards.Card href="/v2/..." />)
  const tokenRe =
    /(`+)(?:(?!\1)[\s\S])+?\1|(\[(?:`[^`\n]*`|[^[\]`\n]|\n(?!\n))*\]\()(\/(?!\/)[^)\s]+)((?:\s+(?:"[^"]*"|'[^']*'))?\))|(\bhref=)(["'])(\/(?!\/)[^"']+)\6/g;

  return chunk.replace(
    tokenRe,
    (match, _codeTicks, mdPrefix, mdUrl, mdSuffix, hrefPrefix, hrefQuote, hrefUrl) => {
      if (mdPrefix && mdUrl) {
        return `${mdPrefix}${rewriteInternalUrl(mdUrl, baseUrl, knownRoutes)}${mdSuffix}`;
      }
      if (hrefPrefix && hrefUrl) {
        return `${hrefPrefix}${hrefQuote}${rewriteInternalUrl(hrefUrl, baseUrl, knownRoutes)}${hrefQuote}`;
      }
      return match;
    },
  );
}

export function rewriteInternalLinks(body, baseUrl = siteUrl, knownRoutes = null) {
  const lines = body.split('\n');
  const out = [];
  let proseBuf = [];
  let fenceChar = null;
  let fenceLen = 0;

  const flushProse = () => {
    if (proseBuf.length === 0) return;
    out.push(rewriteProseChunk(proseBuf.join('\n'), baseUrl, knownRoutes));
    proseBuf = [];
  };

  for (const line of lines) {
    if (!fenceChar) {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (open) {
        flushProse();
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        out.push(line);
      } else {
        proseBuf.push(line);
      }
    } else {
      out.push(line);
      const close = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  flushProse();

  return out.join('\n');
}

function legacyVersionBanner(route) {
  if (route === '/docs' || route.startsWith('/docs/')) {
    return [
      '> **GraphQL Mesh v0 documentation (superseded).** Prefer [Mesh v2](https://graphql-mesh.dev/v2.md).',
      '> [Migrate to GraphQL Mesh v2](https://graphql-mesh.dev/v2/guides/migration.md).',
      '',
    ].join('\n');
  }
  if (route === '/v1' || route.startsWith('/v1/')) {
    return [
      '> **GraphQL Mesh v1 documentation (superseded).** Prefer [Mesh v2](https://graphql-mesh.dev/v2.md).',
      '> [Migrate to GraphQL Mesh v2](https://graphql-mesh.dev/v2/guides/migration.md).',
      '',
    ].join('\n');
  }
  return '';
}

function writeMarkdownTwin(file, route, knownRoutes) {
  const raw = fs.readFileSync(file, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const title = data.title || firstHeading(body) || route;
  const description = data.description || '';
  const rewrittenBody = rewriteInternalLinks(body.trim(), siteUrl, knownRoutes);
  const front = [
    '---',
    `title: ${JSON.stringify(title)}`,
    description ? `description: ${JSON.stringify(description)}` : null,
    `canonical: ${JSON.stringify(`${siteUrl}${route}`)}`,
    '---',
  ]
    .filter(Boolean)
    .join('\n');

  const twinBody = `${front}\n\n${legacyVersionBanner(route)}${rewrittenBody}\n`;
  const outPath = path.join(publicRoot, `${route.slice(1)}.md`);
  ensureDir(outPath);
  fs.writeFileSync(outPath, twinBody);
  return { route, title, description, twinBody };
}

/**
 * Copy one skill directory tree (SKILL.md plus optional references/, scripts/, templates/).
 * Requires SKILL.md at the skill root.
 */
export function copySkillTree(skillSourceDir, destSkillDir) {
  const skillFile = path.join(skillSourceDir, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    throw new Error(`Missing SKILL.md in ${skillSourceDir}`);
  }
  fs.rmSync(destSkillDir, { recursive: true, force: true });
  fs.cpSync(skillSourceDir, destSkillDir, { recursive: true });
}

function copySkills() {
  const published = [];
  const publicSkillsRoot = path.join(publicRoot, 'skills');
  // Always reconcile: drop stale published skills before copying current sources.
  fs.rmSync(publicSkillsRoot, { recursive: true, force: true });
  if (!fs.existsSync(skillsRoot)) return published;
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(skillsRoot, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const destDir = path.join(publicSkillsRoot, entry.name);
    copySkillTree(skillDir, destDir);
    published.push({
      name: entry.name,
      url: `${siteUrl}/skills/${entry.name}/SKILL.md`,
    });
  }
  return published;
}

function collectTreePages(tree) {
  if (!fs.existsSync(tree.root)) return [];
  const rootMeta = readMeta(tree.root) || {};
  const nav = walkNav(tree.root, tree.hrefBase, rootMeta, tree.root);
  const byRoute = new Map();
  for (const entry of nav) {
    if (!byRoute.has(entry.route)) byRoute.set(entry.route, entry);
  }
  return [...byRoute.values()];
}

function clearGeneratedDocsArtifacts() {
  // Replace owned outputs so removed pages do not linger across unclean checkouts.
  for (const name of ['llms.txt', 'llms-full.txt', 'v2.md', 'v1.md', 'docs.md']) {
    fs.rmSync(path.join(publicRoot, name), { force: true });
  }
  for (const name of ['v2', 'v1', 'docs']) {
    fs.rmSync(path.join(publicRoot, name), { recursive: true, force: true });
  }
}

function main() {
  clearGeneratedDocsArtifacts();

  /** @type {Map<string, { route: string, title: string, file: string }>} */
  const allByRoute = new Map();
  /** @type {Map<string, { route: string, title: string, file: string }[]>} */
  const byTree = new Map();

  for (const tree of DOC_TREES) {
    const pages = collectTreePages(tree);
    byTree.set(tree.id, pages);
    for (const entry of pages) {
      if (!allByRoute.has(entry.route)) allByRoute.set(entry.route, entry);
    }
  }

  const knownRoutes = new Set(allByRoute.keys());
  /** @type {Map<string, { route: string, title: string, description: string, twinBody: string }>} */
  const written = new Map();
  for (const entry of allByRoute.values()) {
    written.set(entry.route, writeMarkdownTwin(entry.file, entry.route, knownRoutes));
  }

  // Also expose /v2/index.md (and v1/docs) twins for agents that append index
  for (const hrefBase of ['/v2', '/v1', '/docs']) {
    const indexPage = written.get(hrefBase);
    if (!indexPage) continue;
    const src = path.join(publicRoot, `${hrefBase.slice(1)}.md`);
    const dest = path.join(publicRoot, hrefBase.slice(1), 'index.md');
    ensureDir(dest);
    fs.copyFileSync(src, dest);
  }

  const skills = copySkills();
  const v2Pages = (byTree.get('v2') || []).map(e => written.get(e.route)).filter(Boolean);

  const lines = [
    '# GraphQL Mesh',
    '',
    '> Federation Framework for any API -- Generate, Hand-write, or Generate-then-edit Mesh subgraph SDL (agents: selective Hand-write first, or Generate + filter for large specs); compose and serve on Hive Gateway or any Federation-compatible gateway.',
    '',
    '## Full documentation dump',
    '',
    `- [llms-full.txt (v2 docs as one file)](${siteUrl}/llms-full.txt)`,
    '',
    '## Agent skills (preferred agent lever)',
    '',
    'Skills teach the recommended GraphQL Mesh path. Use these before relying on this index alone.',
    '',
    ...skills.map(s => `- [${s.name}](${s.url})`),
    skills.length ? '' : '- (no skills published yet)',
    '',
    '## Specs',
    '',
    `- [Mesh directive specs (llms.txt)](${specsLlms})`,
    '',
    '## GraphQL Mesh documentation (site-for-LLMs page index)',
    '',
    ...v2Pages.map(p => {
      const desc = p.description ? `: ${p.description}` : '';
      return `- [${p.title}](${siteUrl}${p.route}.md)${desc}`;
    }),
    '',
  ];

  fs.writeFileSync(path.join(publicRoot, 'llms.txt'), lines.join('\n'));

  // Concatenate ordered v2 Markdown twins into one dump (Guild-style llms-full).
  const fullParts = v2Pages.map(p => p.twinBody.trim());
  fs.writeFileSync(path.join(publicRoot, 'llms-full.txt'), `${fullParts.join('\n\n')}\n`);

  console.log(
    `Wrote public/llms.txt, public/llms-full.txt, ${written.size} Markdown twins (v2/v1/docs), and ${skills.length} skill(s)`,
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
