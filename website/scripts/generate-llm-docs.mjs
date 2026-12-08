/**
 * Static-export Mesh docs: write /llms.txt and /v2/**.md twins into public/.
 * Run before `next build` / `next dev` so crawlers and agents get Markdown.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteRoot = path.resolve(__dirname, '..');
const contentRoot = path.join(websiteRoot, 'src/content/v2');
const skillsRoot = path.join(websiteRoot, 'skills');
const publicRoot = path.join(websiteRoot, 'public');
const siteUrl = (process.env.SITE_URL || 'https://graphql-mesh.dev').replace(/\/$/, '');
const specsLlms = 'https://specs.graphql-mesh.dev/llms.txt';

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
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('_')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMdxFiles(full));
    else if (entry.name.endsWith('.mdx')) out.push(full);
  }
  return out;
}

function routeFromFile(file) {
  let rel = path.relative(contentRoot, file).replace(/\\/g, '/');
  rel = rel.replace(/\.mdx$/, '');
  if (rel.endsWith('/index')) rel = rel.slice(0, -'/index'.length);
  if (rel === 'index') return '/v2';
  return `/v2/${rel}`;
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

function walkNav(dir, hrefBase, meta) {
  const entries = [];
  const order = meta ? Object.keys(meta) : [];
  const seen = new Set();

  const visitKey = key => {
    if (seen.has(key) || key.startsWith('_')) return;
    seen.add(key);
    const childDir = path.join(dir, key);
    const pageFile = path.join(dir, `${key}.mdx`);
    const indexFile = path.join(childDir, 'index.mdx');
    const title = titleOf(meta?.[key], key);

    // Nested `_meta` "index" is the section root already registered by the parent key.
    if (key === 'index') {
      if (fs.existsSync(pageFile)) {
        const route = hrefBase === '/v2' ? '/v2' : hrefBase;
        entries.push({ route, title, file: pageFile });
      }
      return;
    }

    if (fs.existsSync(pageFile)) {
      entries.push({ route: `${hrefBase}/${key}`, title, file: pageFile });
    } else if (fs.existsSync(indexFile)) {
      entries.push({
        route: `${hrefBase}/${key}`,
        title,
        file: indexFile,
      });
    }

    if (fs.existsSync(childDir) && fs.statSync(childDir).isDirectory()) {
      const childMeta = readMeta(childDir);
      entries.push(...walkNav(childDir, `${hrefBase}/${key}`, childMeta));
    }
  };

  for (const key of order) visitKey(key);

  // Files not listed in _meta
  for (const file of listMdxFiles(dir)) {
    const route = routeFromFile(file);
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
  const isV2Twin =
    !hasExtension &&
    (knownRoutes
      ? knownRoutes.has(normalized)
      : normalized === '/v2' || normalized.startsWith('/v2/'));

  if (isV2Twin) {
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

  const outPath =
    route === '/v2'
      ? path.join(publicRoot, 'v2.md')
      : path.join(publicRoot, `${route.slice(1)}.md`);
  ensureDir(outPath);
  fs.writeFileSync(outPath, `${front}\n\n${rewrittenBody}\n`);
  return { route, title, description };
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

function main() {
  const rootMeta = readMeta(contentRoot) || {};
  const nav = walkNav(contentRoot, '/v2', rootMeta);

  // Dedupe by route (prefer first / meta-ordered)
  const byRoute = new Map();
  for (const entry of nav) {
    if (!byRoute.has(entry.route)) byRoute.set(entry.route, entry);
  }

  const knownRoutes = new Set(byRoute.keys());
  const pages = [];
  for (const entry of byRoute.values()) {
    pages.push(writeMarkdownTwin(entry.file, entry.route, knownRoutes));
  }

  // Also expose /v2/index.md twin for agents that append index
  const indexPage = pages.find(p => p.route === '/v2');
  if (indexPage) {
    const src = path.join(publicRoot, 'v2.md');
    const dest = path.join(publicRoot, 'v2', 'index.md');
    ensureDir(dest);
    fs.copyFileSync(src, dest);
  }

  const skills = copySkills();

  const lines = [
    '# GraphQL Mesh',
    '',
    '> Federation Framework for any API -- Generate, Hand-write, or Generate-then-edit Mesh subgraph SDL (agents: selective Hand-write first, or Generate + filter for large specs); compose and serve on Hive Gateway or any Federation-compatible gateway.',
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
    ...pages.map(p => {
      const desc = p.description ? `: ${p.description}` : '';
      return `- [${p.title}](${siteUrl}${p.route}.md)${desc}`;
    }),
    '',
  ];

  fs.writeFileSync(path.join(publicRoot, 'llms.txt'), lines.join('\n'));
  console.log(
    `Wrote public/llms.txt, ${pages.length} Markdown twins under public/v2, and ${skills.length} skill(s)`,
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
