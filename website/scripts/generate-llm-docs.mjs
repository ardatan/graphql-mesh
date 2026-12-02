/**
 * Static-export Mesh docs: write /llms.txt, /v2/**.md twins, and /skills/<name>/SKILL.md into public/.
 * Run before `astro build` / `astro dev` so crawlers and coding agents get clean Markdown.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_TERMS, CONCEPTS, DIRECTIVES, PROTOCOLS } from '../src/lib/directive-specs.mjs';
import { resolveSiteConfig, SPECS_LLMS_URL } from '../src/lib/site-url.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteRoot = path.resolve(__dirname, '..');
const contentRoot = path.join(websiteRoot, 'src/content/starlight/v2');
const skillsRoot = path.join(websiteRoot, 'skills');
const publicRoot = path.join(websiteRoot, 'public');
const { siteUrl } = resolveSiteConfig(process.env);

const ROUTE_ORDER = [
  '/v2',
  '/v2/examples/music-store',
  '/v2/examples/music-store/reviews-fets',
  '/v2/examples/music-store/recommendations-grpc',
  '/v2/guides/migration',
  '/v2/guides/migration/from-v0-v1',
];

function listMdxFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('_')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMdxFiles(full));
    else if (entry.name.endsWith('.mdx') || entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function routeFromFile(file) {
  let rel = path.relative(contentRoot, file).replace(/\\/g, '/');
  rel = rel.replace(/\.(mdx|md)$/, '');
  if (rel.endsWith('/index')) rel = rel.slice(0, -'/index'.length);
  if (rel === 'index') return '/v2';
  return `/v2/${rel}`;
}

export function parseFrontmatter(raw) {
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
      if (key) {
        data[key] = buf
          .join(' ')
          .trim()
          .replace(/^["']|["']$/g, '');
      }
      key = m[1];
      buf = [m[2]];
      if (m[2] === '>' || m[2] === '|') buf = [];
    } else if (key) {
      buf.push(line.trim());
    }
  }
  if (key) {
    data[key] = buf
      .join(' ')
      .trim()
      .replace(/^["']|["']$/g, '');
  }
  return { data, body };
}

function firstHeading(body) {
  const m = /^#\s+(.+)$/m.exec(body);
  return m ? m[1].trim() : null;
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function readAttr(attrs, name) {
  const m = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

function resolveRefTag(tagName, attrs, innerText) {
  const name = readAttr(attrs, 'name');
  const labelAttr = readAttr(attrs, 'label');
  const registries = {
    DirectiveRef: { map: DIRECTIVES, code: true },
    ProtocolRef: { map: PROTOCOLS, code: false },
    ConceptRef: { map: CONCEPTS, code: false },
    ApiRef: { map: API_TERMS, code: false },
  };
  const reg = registries[tagName];
  const entry = reg?.map?.[name];
  if (!entry) {
    return innerText || labelAttr || name;
  }
  const text = (innerText || labelAttr || entry.label).trim();
  const formatted = reg.code && !text.startsWith('`') ? `\`${text}\`` : text;
  return `[${formatted}](${entry.href})`;
}

/**
 * Convert MDX JSX wrappers and inline ref components outside fenced code blocks into clean Markdown
 * so `.md` twins render cleanly and expose real clickable Markdown links.
 */
export function cleanMdxProse(prose) {
  let out = prose;

  // Remove top-level MDX import statements and prettier-ignore JSX comments
  out = out.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
  out = out.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

  // Replace self-closing and paired DirectiveRef / ConceptRef / ProtocolRef / ApiRef tags
  out = out.replace(
    /<(DirectiveRef|ProtocolRef|ConceptRef|ApiRef)\b([^>]*?)\/>/g,
    (match, tagName, attrs) => resolveRefTag(tagName, attrs, ''),
  );
  out = out.replace(
    /<(DirectiveRef|ProtocolRef|ConceptRef|ApiRef)\b([^>]*)>([\s\S]*?)<\/\1>/g,
    (match, tagName, attrs, inner) => resolveRefTag(tagName, attrs, inner),
  );

  // Convert <Cards.Card ... /> to Markdown list links and drop <Cards> wrappers
  out = out.replace(/^[ \t]*<Cards\.Card\b([\s\S]*?)\/>/gm, (match, attrs) => {
    const title = readAttr(attrs, 'title');
    const href = readAttr(attrs, 'href');
    if (title && href) return `- [${title}](${href})`;
    return '';
  });
  out = out.replace(/^[ \t]*<\/?Cards>[ \t]*\n?/gm, '');

  // Unwrap <Callout ...>...</Callout> blocks into blockquotes
  out = out.replace(/<Callout\b[^>]*>([\s\S]*?)<\/Callout>/g, (match, inner) => {
    const cleaned = inner
      .trim()
      .split('\n')
      .map(line => `> ${line.trim()}`)
      .join('\n');
    return `${cleaned}\n`;
  });

  // Replace visual diagram components with plain Markdown summaries
  out = out.replace(/<V2FlowDiagram\b([\s\S]*?)\/>/g, (match, attrs) => {
    const aria = readAttr(attrs, 'ariaLabel');
    return aria ? `> Diagram: ${aria}\n` : '';
  });
  out = out.replace(
    /<V2JourneyCards\s*\/>/g,
    [
      '- [Hand-write](/v2/examples/music-store/recommendations-grpc): Selective connect and expose in `.graphql`.',
      '- [Generate](/v2/examples/music-store#stage-1-generate-the-chinook-catalog): Emit SDL from OpenAPI, SQL, protobuf, and more via `mesh.config.ts`.',
      '- [Generate-then-edit](/v2/examples/music-store/reviews-fets): Generate once, trim to the fields you need, own the `.graphql`, and re-compose.',
    ].join('\n'),
  );

  return out.replace(/\n{3,}/g, '\n\n').trim();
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
  const tokenRe =
    /(`+)(?:(?!\1)[\s\S])+?\1|(\[(?:`[^`\n]*`|[^[\]`\n]|\n(?!\n))*\]\()(\/(?!\/)[^)\s]+)((?:\s+(?:"[^"]*"|'[^']*'))?\))|(\bhref=)(["'])(\/(?!\/)[^"']+)\6/g;

  return chunk.replace(
    tokenRe,
    (match, codeTicks, mdPrefix, mdUrl, mdSuffix, hrefPrefix, hrefQuote, hrefUrl) => {
      if (codeTicks) return match;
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

export function transformMdxForTwin(body, baseUrl = siteUrl, knownRoutes = null) {
  const lines = body.split('\n');
  const out = [];
  let proseBuf = [];
  let fenceChar = null;
  let fenceLen = 0;

  const flushProse = () => {
    if (proseBuf.length === 0) return;
    const cleaned = cleanMdxProse(proseBuf.join('\n'));
    if (cleaned) {
      out.push(rewriteProseChunk(cleaned, baseUrl, knownRoutes));
    }
    proseBuf = [];
  };

  for (const line of lines) {
    if (!fenceChar) {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (open) {
        flushProse();
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        // Normalize Nextra-specific code fence tokens in generated Markdown too
        const normalizedFence = line
          .replace(/\bfilename=(["'][^"']+["'])/g, 'title=$1')
          .replace(/(?:^|\s)npm2yarn(?=\s|$)/g, '');
        out.push(normalizedFence);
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

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function writeMarkdownTwin(file, route, knownRoutes) {
  const raw = fs.readFileSync(file, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const title = data.title || firstHeading(body) || route;
  const description = data.description || '';
  const bodyWithoutDuplicateH1 = body.trim();
  const hasH1 = /^#\s+/m.test(bodyWithoutDuplicateH1);
  const rewrittenBody = transformMdxForTwin(bodyWithoutDuplicateH1, siteUrl, knownRoutes);
  const front = [
    '---',
    `title: ${JSON.stringify(title)}`,
    description ? `description: ${JSON.stringify(description)}` : null,
    `canonical: ${JSON.stringify(`${siteUrl}${route}`)}`,
    '---',
  ]
    .filter(Boolean)
    .join('\n');

  const headingPrefix = hasH1 ? '' : `# ${title}\n\n`;
  const outPath =
    route === '/v2'
      ? path.join(publicRoot, 'v2.md')
      : path.join(publicRoot, `${route.slice(1)}.md`);
  ensureDir(outPath);
  fs.writeFileSync(outPath, `${front}\n\n${headingPrefix}${rewrittenBody}\n`);
  return { route, title, description };
}

function copySkills() {
  const published = [];
  const publicSkillsRoot = path.join(publicRoot, 'skills');
  fs.rmSync(publicSkillsRoot, { recursive: true, force: true });
  if (!fs.existsSync(skillsRoot)) return published;
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const dest = path.join(publicSkillsRoot, entry.name, 'SKILL.md');
    ensureDir(dest);
    fs.copyFileSync(skillFile, dest);
    published.push({
      name: entry.name,
      url: `${siteUrl}/skills/${entry.name}/SKILL.md`,
    });
  }
  return published.sort((a, b) => a.name.localeCompare(b.name));
}

function main() {
  // Clean stale generated /v2 twins before regenerating
  fs.rmSync(path.join(publicRoot, 'v2'), { recursive: true, force: true });
  fs.rmSync(path.join(publicRoot, 'v2.md'), { force: true });

  const files = listMdxFiles(contentRoot);
  const entries = files.map(file => ({
    file,
    route: routeFromFile(file),
  }));

  entries.sort((a, b) => {
    const ai = ROUTE_ORDER.indexOf(a.route);
    const bi = ROUTE_ORDER.indexOf(b.route);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.route.localeCompare(b.route);
  });

  const knownRoutes = new Set(entries.map(e => e.route));
  const pages = entries.map(entry => writeMarkdownTwin(entry.file, entry.route, knownRoutes));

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
    '> Federation Framework for any API: selective Mesh subgraph SDL (Hand-write) or Generate + filter (especially for large specs); REST, SQL, gRPC, and GraphQL at equal weight; compose and serve on Hive Gateway or any Federation-compatible gateway.',
    '',
    '## Agent skills (preferred agent lever)',
    '',
    'Skills teach the recommended Mesh v2 path. Use these before relying on this index alone.',
    '',
    ...skills.map(s => `- [${s.name}](${s.url})`),
    skills.length ? '' : '- (no skills published yet)',
    '',
    '## Specs',
    '',
    `- [Mesh directive specs (llms.txt)](${SPECS_LLMS_URL})`,
    '',
    '## Mesh v2 documentation (site-for-LLMs page index)',
    '',
    ...pages.map(p => {
      const desc = p.description ? `: ${p.description}` : '';
      return `- [${p.title}](${siteUrl}${p.route}.md)${desc}`;
    }),
    '',
  ];

  fs.writeFileSync(path.join(publicRoot, 'llms.txt'), lines.join('\n'));
  console.log(
    `Wrote public/llms.txt (${siteUrl}), ${pages.length} Markdown twins under public/v2, and ${skills.length} skill(s)`,
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
