#!/usr/bin/env node
/**
 * Build static HTML for https://specs.graphql-mesh.dev from content/*.graphql,
 * optional content/<family>/<version>.docs.json (dual-audience prose), and families.json.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const outDir = join(root, 'out');
const origin = 'https://specs.graphql-mesh.dev';
const siteTitle = 'GraphQL Mesh Specs';
const siteBrand = 'GraphQL Mesh Specs';

const families = JSON.parse(readFileSync(join(root, 'families.json'), 'utf8'));

function esc(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Plain prose -> paragraphs; inline `code` spans. */
function prose(text) {
  if (!text) return '';
  return String(text)
    .split(/\n\n+/)
    .map(block => {
      const html = esc(block.trim()).replace(/`([^`]+)`/g, '<code>$1</code>');
      return `<p>${html.replaceAll('\n', '<br>')}</p>`;
    })
    .join('\n');
}

/** Plain prose as Markdown paragraphs (already mostly Markdown-friendly). */
function mdProse(text) {
  if (!text) return '';
  return String(text)
    .split(/\n\n+/)
    .map(block => block.trim())
    .filter(Boolean)
    .join('\n\n');
}

/** Fence code for Markdown. Does not decode escapes; SDL must keep GraphQL `\n` etc. */
function mdFence(code, lang = 'graphql') {
  const text = String(code).trim();
  return `\`\`\`${lang}\n${text}\n\`\`\``;
}

/** Fence a docs.json example after expanding JSON-escaped whitespace for readability. */
function mdExampleFence(code, lang = 'graphql') {
  return mdFence(decodeExample(code), lang);
}

/** Expand JSON-escaped newlines/tabs so <pre> examples wrap instead of showing literal \n. */
function decodeExample(code) {
  return String(code).replaceAll('\\n', '\n').replaceAll('\\r', '\r').replaceAll('\\t', '\t');
}

function exampleFigure(code, caption = 'Example') {
  if (!code) return '';
  const text = decodeExample(code).trim();
  return `<figure class="spec-example">
    <figcaption>${esc(caption)}</figcaption>
    <pre class="graphql"><code>${esc(text)}</code></pre>
  </figure>`;
}

function loadDocs(familyName, version) {
  const path = join(root, 'content', familyName, `${version}.docs.json`);
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Split SDL into top-level definitions (directive / enum / scalar / type). */
function splitDefinitions(sdl) {
  const lines = sdl.replace(/\r\n/g, '\n').split('\n');
  const defs = [];
  let buf = [];
  let depth = 0;
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text && !text.split('\n').every(l => l.trim() === '' || l.trim().startsWith('#'))) {
      defs.push(text);
    }
    buf = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') && depth === 0 && buf.length === 0) {
      continue;
    }
    // Require a name after the keyword so arg lines like `type: String` do not split.
    if (
      depth === 0 &&
      buf.length > 0 &&
      /^(directive\s+@|enum\s+\w|scalar\s+\w|type\s+\w|input\s+\w|union\s+\w)/.test(trimmed)
    ) {
      flush();
    }
    buf.push(line);
    depth += (line.match(/\{/g) || []).length;
    depth -= (line.match(/\}/g) || []).length;
    if (depth < 0) depth = 0;
    if (depth === 0 && buf.length > 0 && /\)\s*(repeatable\s+)?on\b/.test(buf.join('\n'))) {
      const joined = buf.join('\n');
      if (/^directive\s+@/.test(joined.trim()) && !joined.includes('{')) {
        flush();
      }
    }
  }
  flush();
  return defs;
}

function defMeta(text) {
  const t = text.trim();
  const dir = t.match(/^directive\s+(@[\w]+)/);
  if (dir) {
    return { kind: 'directive', name: dir[1], id: dir[1], text: t };
  }
  const en = t.match(/^enum\s+(\w+)/);
  if (en) return { kind: 'enum', name: en[1], id: en[1], text: t };
  const sc = t.match(/^scalar\s+(\w+)/);
  if (sc) return { kind: 'scalar', name: sc[1], id: sc[1], text: t };
  const ty = t.match(/^(?:type|input|union)\s+(\w+)/);
  if (ty) return { kind: 'type', name: ty[1], id: ty[1], text: t };
  return {
    kind: 'other',
    name: 'Definition',
    id: `def-${Math.random().toString(36).slice(2, 8)}`,
    text: t,
  };
}

function splitArgsAtCommas(segment) {
  const parts = [];
  let buf = '';
  let depth = 0;
  for (const ch of segment) {
    if (ch === '[' || ch === '(') depth += 1;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function documentedDirectiveArgs(directive, docs) {
  const args = parseDirectiveArgs(directive.text);
  const documented = docs?.args;
  if (!documented) return args;
  return args.filter(arg => Object.prototype.hasOwnProperty.call(documented, arg.name));
}

function documentedDirectiveText(text, args) {
  const names = new Set(args.map(arg => arg.name));
  return text
    .split('\n')
    .filter(line => {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/);
      return !match || names.has(match[1]);
    })
    .join('\n');
}

function parseDirectiveArgs(text) {
  const m = text.match(/directive\s+@\w+\s*\(([\s\S]*?)\)\s*(repeatable\s+)?on\b/);
  if (!m) return [];
  const body = m[1].trim();
  if (!body) return [];
  // GraphQL commas are optional: support newline-, comma-, and whitespace-separated
  // `name: Type` pairs without pulling in the graphql package (CI runs generate with no install).
  const starts = [];
  const re = /(\w+)\s*:/g;
  let match;
  while ((match = re.exec(body)) !== null) {
    starts.push({
      name: match[1],
      typeStart: match.index + match[0].length,
      nameIndex: match.index,
    });
  }
  if (!starts.length) {
    return body
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .flatMap(splitArgsAtCommas)
      .map(part => {
        const am = part.match(/^(\w+)\s*:\s*(.+)$/);
        if (!am) return null;
        return { name: am[1], type: am[2].replace(/,$/, '').trim() };
      })
      .filter(Boolean);
  }
  return starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].nameIndex : body.length;
    const type = body.slice(s.typeStart, end).trim().replace(/,\s*$/, '');
    return { name: s.name, type };
  });
}

function audienceBlock({
  id,
  secid,
  title,
  intro,
  compose,
  loaders,
  runtime,
  validation,
  example,
}) {
  const parts = [];
  if (intro) parts.push(prose(intro));
  if (compose) {
    parts.push(`<h4 class="spec-subhead">Compose</h4>${prose(compose)}`);
  }
  if (loaders) {
    parts.push(`<h4 class="spec-subhead">Schema linking</h4>${prose(loaders)}`);
  }
  if (runtime) {
    parts.push(`<h4 class="spec-subhead">Runtime</h4>${prose(runtime)}`);
  }
  if (validation) {
    parts.push(`<h4 class="spec-subhead">Validation</h4>${prose(validation)}`);
  }
  if (example) parts.push(exampleFigure(example));
  return `
    <section id="${esc(id)}" secid="${esc(secid)}" class="spec-audience">
      <h3 class="spec-definition-head"><span class="spec-secid"><a href="#${esc(id)}">${esc(secid)}</a></span>${esc(title)}</h3>
      ${parts.join('\n')}
    </section>`;
}

function argDocBlock({ argId, secid, name, type, doc }) {
  const d = doc || {};
  const meta = [];
  if (d.defaults) {
    meta.push(
      `<dt>Defaults</dt><dd>${esc(d.defaults).replace(/`([^`]+)`/g, '<code>$1</code>')}</dd>`,
    );
  }
  if (d.constraints) {
    meta.push(
      `<dt>Constraints</dt><dd>${esc(d.constraints).replace(/`([^`]+)`/g, '<code>$1</code>')}</dd>`,
    );
  }
  if (d.validation) {
    meta.push(
      `<dt>Validation</dt><dd>${esc(d.validation).replace(/`([^`]+)`/g, '<code>$1</code>')}</dd>`,
    );
  }
  return `
    <section id="${esc(argId)}" secid="${esc(secid)}" class="spec-arg">
      <h3 class="spec-definition-head"><span class="spec-secid"><a href="#${esc(argId)}">${esc(secid)}</a></span>${esc(name)}: ${esc(type)}</h3>
      ${meta.length ? `<dl class="spec-arg-meta">${meta.join('')}</dl>` : ''}
      <div class="spec-audience-pair">
        <div class="spec-audience-col">
          <h4 class="spec-subhead">For schema authors</h4>
          ${prose(d.authors || 'Not specified.')}
          ${d.example ? exampleFigure(d.example, 'Author example') : ''}
        </div>
        <div class="spec-audience-col">
          <h4 class="spec-subhead">For implementers</h4>
          ${prose(d.implementers || 'Not specified.')}
        </div>
      </div>
    </section>`;
}

function companionDocBlock({ def, secid, docs }) {
  const d = docs || {};
  return `
  <section id="${esc(def.id)}" secid="${esc(secid)}">
    <h2 class="spec-definition-head"><span class="spec-secid"><a href="#${esc(def.id)}">${esc(secid)}</a></span>${esc(def.name)}</h2>
    <figure class="spec-definition"><pre class="graphql"><code>${esc(def.text)}</code></pre></figure>
    ${d.summary ? prose(d.summary) : ''}
    ${
      d.authors || d.implementers
        ? `<div class="spec-audience-pair">
        <div class="spec-audience-col">
          <h4 class="spec-subhead">For schema authors</h4>
          ${prose(d.authors || '')}
        </div>
        <div class="spec-audience-col">
          <h4 class="spec-subhead">For implementers</h4>
          ${prose(d.implementers || '')}
        </div>
      </div>`
        : ''
    }
    ${d.example ? exampleFigure(d.example) : ''}
  </section>`;
}

function layout({ title, body, canonical, markdownHref }) {
  // Root-relative discovery so preview hosts resolve to preview content;
  // canonical stays on the production @link origin.
  const alternate = markdownHref
    ? `<link rel="alternate" type="text/markdown" href="${esc(markdownHref)}">\n`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="canonical" href="${esc(canonical)}">
${alternate}<link rel="describedby" href="/llms.txt">
<link rel="stylesheet" href="/assets/spec.css">
</head>
<body>
<header class="site-bar">
  <a class="brand" href="/">${esc(siteBrand)}</a>
  <span class="origin">${esc(origin)}</span>
</header>
${body}
<footer class="site-bar foot">
  <p>${esc(siteTitle)}. Family URLs are Federation <code>@link</code> identifiers. Each page documents schema authors and implementers, with numbered definitions and raw <code>.graphql</code>.</p>
  <p><a href="https://github.com/ardatan/graphql-mesh">ardatan/graphql-mesh</a></p>
</footer>
</body>
</html>
`;
}

function familyPage(family, sdl, docs) {
  const version = family.version || 'v0.1';
  const url = `${origin}/${family.name}/${version}`;
  const defs = splitDefinitions(sdl).map(defMeta);
  const directives = defs.filter(d => d.kind === 'directive');
  const companions = defs.filter(d => d.kind !== 'directive');
  const dirDocs = docs.directives || {};
  const companionDocs = { ...(docs.scalars || {}), ...(docs.enums || {}), ...(docs.types || {}) };

  let sec = 0;
  const tocItems = [];
  const sections = [];

  sec += 1;
  tocItems.push(
    `<li><a href="#sec-Overview"><span class="spec-secid">${sec}</span>Overview</a></li>`,
  );
  sections.push(`
<section id="sec-Overview" secid="${sec}">
  <h1 class="spec-definition-head"><span class="spec-secid"><a href="#sec-Overview">${sec}</a></span>Overview</h1>
  <p>${esc(family.summary)}</p>
  <p class="url"><code>${esc(url)}</code>
    · <a href="/${esc(family.name)}/${esc(version)}.graphql">raw GraphQL</a></p>
  <p class="stamp"><strong>How to import:</strong> ${esc(family.stamp || 'see @link example below')}</p>
  <p>This is a specification: each directive explains <strong>how it works for schema authors</strong> and <strong>what an implementer must do</strong>. Import names with Federation <code>@link</code> as shown.</p>
  <figure class="spec-example">
    <figcaption>Example @link usage</figcaption>
    <pre class="graphql"><code>extend schema
  @link(
    url: "${esc(url)}"
    import: [${family.imports.map(i => `"${esc(i)}"`).join(', ')}]
  )</code></pre>
  </figure>
  ${
    family.notes?.length
      ? `<ul class="notes">${family.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`
      : ''
  }
</section>`);

  if (companions.length) {
    sec += 1;
    const cSec = sec;
    tocItems.push(
      `<li><a href="#sec-Schema-additions"><span class="spec-secid">${cSec}</span>Schema additions</a><ol>${companions
        .map(
          (c, i) =>
            `<li><a href="#${esc(c.id)}"><span class="spec-secid">${cSec}.${i + 1}</span>${esc(c.name)}</a></li>`,
        )
        .join('')}</ol></li>`,
    );
    sections.push(`
<section id="sec-Schema-additions" secid="${cSec}">
  <h1 class="spec-definition-head"><span class="spec-secid"><a href="#sec-Schema-additions">${cSec}</a></span>Schema additions</h1>
  ${companions
    .map((c, i) =>
      companionDocBlock({ def: c, secid: `${cSec}.${i + 1}`, docs: companionDocs[c.name] }),
    )
    .join('')}
</section>`);
  }

  sec += 1;
  const dSec = sec;

  const dirToc = directives
    .map((d, i) => {
      const id = `${dSec}.${i + 1}`;
      const args = documentedDirectiveArgs(d, dirDocs[d.name]);
      const sub = [
        `<li><a href="#${esc(d.id)}-authors"><span class="spec-secid">${id}.A</span>For schema authors</a></li>`,
        `<li><a href="#${esc(d.id)}-implementers"><span class="spec-secid">${id}.I</span>For implementers</a></li>`,
        ...args.map(
          (a, j) =>
            `<li><a href="#${esc(d.id)}.${esc(a.name)}"><span class="spec-secid">${id}.${j + 1}</span>${esc(a.name)}</a></li>`,
        ),
      ];
      return `<li><a href="#${esc(d.id)}"><span class="spec-secid">${id}</span>${esc(d.name)}</a><ol>${sub.join('')}</ol></li>`;
    })
    .join('');

  tocItems.push(
    `<li><a href="#sec-Directives"><span class="spec-secid">${dSec}</span>Directives</a><ol>${dirToc}</ol></li>`,
  );

  const dirSections = directives
    .map((d, i) => {
      const id = `${dSec}.${i + 1}`;
      const dd = dirDocs[d.name] || {};
      const args = documentedDirectiveArgs(d, dd);
      const directiveText = documentedDirectiveText(d.text, args);
      const argBlocks = args
        .map((a, j) =>
          argDocBlock({
            argId: `${d.id}.${a.name}`,
            secid: `${id}.${j + 1}`,
            name: a.name,
            type: a.type,
            doc: (dd.args || {})[a.name],
          }),
        )
        .join('');
      return `
  <section id="${esc(d.id)}" secid="${id}">
    <h2 class="spec-definition-head"><span class="spec-secid"><a href="#${esc(d.id)}">${id}</a></span>${esc(d.name)}</h2>
    ${dd.summary ? prose(dd.summary) : ''}
    <figure class="spec-definition"><pre class="graphql"><code>${esc(directiveText)}</code></pre></figure>
    ${audienceBlock({
      id: `${d.id}-authors`,
      secid: `${id}.A`,
      title: 'For schema authors',
      intro: dd.authors?.intro,
      example: dd.authors?.example,
    })}
    ${audienceBlock({
      id: `${d.id}-implementers`,
      secid: `${id}.I`,
      title: 'For implementers',
      intro: dd.implementers?.intro,
      compose: dd.implementers?.compose,
      loaders: dd.implementers?.loaders,
      runtime: dd.implementers?.runtime,
      validation: dd.implementers?.validation,
      example: dd.implementers?.example,
    })}
    ${argBlocks}
  </section>`;
    })
    .join('');

  sections.push(`
<section id="sec-Directives" secid="${dSec}">
  <h1 class="spec-definition-head"><span class="spec-secid"><a href="#sec-Directives">${dSec}</a></span>Directives</h1>
  ${dirSections}
</section>`);

  return layout({
    title: `${family.title} ${version} - ${siteTitle}`,
    canonical: url,
    markdownHref: `/${family.name}/${version}.md`,
    body: `
<article class="spec-page">
  <p class="crumb"><a href="/">${esc(siteBrand)}</a> / ${esc(family.name)} / ${esc(version)}</p>
  <h1 class="page-title">${esc(family.title)} <span class="ver">${esc(version)}</span></h1>
  <p class="lede">${esc(family.summary)}</p>
  <nav class="spec-toc">
    <div class="title">Contents</div>
    <ol>${tocItems.join('')}</ol>
  </nav>
  ${sections.join('\n')}
</article>
`,
  });
}

/** LLM-friendly Markdown twin of a family page (same URL + `.md`). */
function familyPageMd(family, sdl, docs) {
  const version = family.version || 'v0.1';
  const url = `${origin}/${family.name}/${version}`;
  const defs = splitDefinitions(sdl).map(defMeta);
  const directives = defs.filter(d => d.kind === 'directive');
  const companions = defs.filter(d => d.kind !== 'directive');
  const dirDocs = docs.directives || {};
  const companionDocs = { ...(docs.scalars || {}), ...(docs.enums || {}), ...(docs.types || {}) };

  const parts = [
    `# ${family.title} ${version}`,
    '',
    `> ${family.summary}`,
    '',
    `- HTML: ${url}`,
    `- Raw GraphQL: ${url}.graphql`,
    `- @link: \`${url}\``,
    '',
    family.stamp ? `**How to import:** ${family.stamp}` : '',
    '',
    '```graphql',
    'extend schema',
    '  @link(',
    `    url: "${url}"`,
    `    import: [${family.imports.map(i => `"${i}"`).join(', ')}]`,
    '  )',
    '```',
    '',
  ];

  if (family.notes?.length) {
    parts.push('## Notes', '');
    for (const n of family.notes) parts.push(`- ${n}`);
    parts.push('');
  }

  if (companions.length) {
    parts.push('## Schema additions', '');
    for (const c of companions) {
      const d = companionDocs[c.name] || {};
      parts.push(`### ${c.name}`, '', mdFence(c.text), '');
      if (d.summary) parts.push(mdProse(d.summary), '');
      if (d.authors) parts.push('#### For schema authors', '', mdProse(d.authors), '');
      if (d.implementers) parts.push('#### For implementers', '', mdProse(d.implementers), '');
      if (d.example) parts.push(mdExampleFence(d.example), '');
    }
  }

  parts.push('## Directives', '');
  for (const d of directives) {
    const dd = dirDocs[d.name] || {};
    const args = documentedDirectiveArgs(d, dd);
    parts.push(`### ${d.name}`, '');
    if (dd.summary) parts.push(mdProse(dd.summary), '');
    parts.push(mdFence(documentedDirectiveText(d.text, args)), '');

    parts.push('#### For schema authors', '');
    if (dd.authors?.intro) parts.push(mdProse(dd.authors.intro), '');
    if (dd.authors?.example) parts.push(mdExampleFence(dd.authors.example), '');

    parts.push('#### For implementers', '');
    if (dd.implementers?.intro) parts.push(mdProse(dd.implementers.intro), '');
    if (dd.implementers?.compose) {
      parts.push('**Compose**', '', mdProse(dd.implementers.compose), '');
    }
    if (dd.implementers?.loaders) {
      parts.push('**Schema linking**', '', mdProse(dd.implementers.loaders), '');
    }
    if (dd.implementers?.runtime) {
      parts.push('**Runtime**', '', mdProse(dd.implementers.runtime), '');
    }
    if (dd.implementers?.validation) {
      parts.push('**Validation**', '', mdProse(dd.implementers.validation), '');
    }
    if (dd.implementers?.example) parts.push(mdExampleFence(dd.implementers.example), '');

    for (const a of args) {
      const ad = (dd.args || {})[a.name] || {};
      parts.push(`#### ${a.name}: ${a.type}`, '');
      if (ad.defaults) parts.push(`- Defaults: ${ad.defaults}`);
      if (ad.constraints) parts.push(`- Constraints: ${ad.constraints}`);
      if (ad.validation) parts.push(`- Validation: ${ad.validation}`);
      if (ad.defaults || ad.constraints || ad.validation) parts.push('');
      if (ad.authors) {
        parts.push('##### For schema authors', '', mdProse(ad.authors), '');
      }
      if (ad.example) parts.push(mdExampleFence(ad.example), '');
      if (ad.implementers) {
        parts.push('##### For implementers', '', mdProse(ad.implementers), '');
      }
    }
  }

  return parts.filter((line, i, arr) => !(line === '' && arr[i - 1] === '')).join('\n') + '\n';
}

function indexPageMd(families) {
  const lines = [
    `# ${siteTitle}`,
    '',
    `> Specification of GraphQL Mesh directive families published at \`${origin}/<family>/v0.1\`.`,
    '',
    'Each family page documents **schema authors** and **implementers**, with numbered definitions and raw GraphQL.',
    'Prefer the Markdown twins linked from [`/llms.txt`](./llms.txt) when indexing for agents.',
    '',
    '## Current Specs',
    '',
  ];
  for (const f of families) {
    const version = f.version || 'v0.1';
    lines.push(
      `- [${f.title} ${version}](./${f.name}/${version}.md): ${f.summary} ([HTML](./${f.name}/${version}), [GraphQL](./${f.name}/${version}.graphql))`,
    );
  }
  lines.push(
    '',
    '## Outside this host',
    '',
    '- HTTP/REST Connectors `@connect` / `@source`: https://specs.apollo.dev/connect/v0.2',
    '- Federation / join / link specs: https://specs.apollo.dev/',
    '- Federation Spec draft `@lookup` / `@is` / `@internal`: https://graphql.github.io/graphql-federation-spec/draft',
    '- Legacy catch-all (read-only): `https://the-guild.dev/graphql/mesh/spec/v1.0`',
    '',
  );
  return lines.join('\n');
}

function llmsTxt(families) {
  const lines = [
    `# ${siteTitle}`,
    '',
    `> GraphQL Mesh \`@link\` directive families for schema authors and implementers. Family URLs are Federation \`@link\` identifiers under \`${origin}/<family>/v0.1\`.`,
    '',
    'Use the Markdown pages below (not the HTML skins) when retrieving directive contracts, examples, and implementer requirements. Each family also publishes raw SDL at the sibling `.graphql` URL.',
    '',
    '## Families',
    '',
  ];
  for (const f of families) {
    const version = f.version || 'v0.1';
    const imports = f.imports.join(', ');
    lines.push(
      `- [${f.title} ${version}](/${f.name}/${version}.md): ${f.summary} Imports: ${imports}.`,
    );
  }
  lines.push(
    '',
    '## Optional',
    '',
    '- [Site index](/index.md): Current Specs list and external pointers',
    '- [Raw GraphQL index](/): HTML home (sibling `.graphql` per family)',
    '- HTTP/REST Connectors: https://specs.apollo.dev/connect/v0.2',
    '- Federation Spec draft (`@lookup` / `@is` / `@internal`): https://graphql.github.io/graphql-federation-spec/draft',
    '',
  );
  return lines.join('\n');
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'assets'), { recursive: true });
cpSync(join(root, 'assets', 'spec.css'), join(outDir, 'assets', 'spec.css'));

const redirects = [];
const currentSpecs = [];
const allSchemas = [];

families.forEach((family, index) => {
  const version = family.version || 'v0.1';
  const sdlPath = join(root, 'content', family.name, `${version}.graphql`);
  const sdl = readFileSync(sdlPath, 'utf8');
  const docs = loadDocs(family.name, version);
  const pageDir = join(outDir, family.name);
  mkdirSync(pageDir, { recursive: true });
  writeFileSync(join(pageDir, `${version}.html`), familyPage(family, sdl, docs));
  writeFileSync(join(pageDir, `${version}.md`), familyPageMd(family, sdl, docs));
  writeFileSync(join(pageDir, `${version}.graphql`), sdl);
  redirects.push(`/${family.name}/${version}/ /${family.name}/${version} 301`);

  const n = index + 1;
  currentSpecs.push(`
<section id="sec-${esc(family.name)}-${esc(version)}" secid="1.${n}">
  <h2><span class="spec-secid"><a href="#sec-${esc(family.name)}-${esc(version)}">1.${n}</a></span>
    <a href="/${esc(family.name)}/${esc(version)}">${esc(family.title)} ${esc(version)}</a></h2>
  <p>${esc(family.summary)}</p>
</section>`);
  allSchemas.push(
    `<li><a href="/${esc(family.name)}/${esc(version)}">${esc(family.name)}/${esc(version)}</a> (<a href="/${esc(family.name)}/${esc(version)}.graphql">graphql</a> · <a href="/${esc(family.name)}/${esc(version)}.md">md</a>)</li>`,
  );
});

writeFileSync(join(outDir, 'index.md'), indexPageMd(families));
writeFileSync(join(outDir, 'llms.txt'), llmsTxt(families));

writeFileSync(
  join(outDir, 'index.html'),
  layout({
    title: siteTitle,
    canonical: `${origin}/`,
    markdownHref: `/index.md`,
    body: `
<article class="spec-page home">
  <h1 class="page-title">${esc(siteTitle)}</h1>
  <p class="lede">Specification of GraphQL Mesh directive families published at
  <code>${esc(origin)}/&lt;family&gt;/v0.1</code>.
  Each family page is written for <strong>schema authors</strong> and <strong>implementers</strong>:
  how the directive works, and what a conforming implementation must do - with overview, TOC,
  numbered definitions, and raw GraphQL.</p>
  <nav class="spec-toc">
    <div class="title">Contents</div>
    <ol>
      <li><a href="#sec-Current-Specs"><span class="spec-secid">1</span>Current Specs</a>
        <ol>${families
          .map(
            (f, i) =>
              `<li><a href="#sec-${esc(f.name)}-${esc(f.version || 'v0.1')}"><span class="spec-secid">1.${i + 1}</span>${esc(f.title)} ${esc(f.version || 'v0.1')}</a></li>`,
          )
          .join('')}</ol>
      </li>
      <li><a href="#sec-All-Schemas"><span class="spec-secid">2</span>All Schemas</a></li>
    </ol>
  </nav>
  <section id="sec-Current-Specs" secid="1">
    <h1 class="spec-definition-head"><span class="spec-secid"><a href="#sec-Current-Specs">1</a></span>Current Specs</h1>
    ${currentSpecs.join('\n')}
  </section>
  <section id="sec-All-Schemas" secid="2">
    <h1 class="spec-definition-head"><span class="spec-secid"><a href="#sec-All-Schemas">2</a></span>All Schemas</h1>
    <ul class="all-schemas">${allSchemas.join('\n')}</ul>
    <h2>Outside this host</h2>
    <ul>
      <li>HTTP/REST Connectors <code>@connect</code> / <code>@source</code>: <a href="https://specs.apollo.dev/connect/v0.2">specs.apollo.dev/connect</a></li>
      <li>Federation / join / link specs: <a href="https://specs.apollo.dev/">specs.apollo.dev</a></li>
      <li>Federation Spec draft <code>@lookup</code> / <code>@is</code> / <code>@internal</code> (prefer for single-object entity resolution): <a href="https://graphql.github.io/graphql-federation-spec/draft">graphql.github.io/graphql-federation-spec/draft</a>. Mesh <code>@merge</code> for list/batch type merging is published under <a href="/core/v0.1">core/v0.1</a>.</li>
      <li>Legacy catch-all (read-only): <code>https://the-guild.dev/graphql/mesh/spec/v1.0</code></li>
    </ul>
  </section>
</article>
`,
  }),
);

writeFileSync(
  join(outDir, '404.html'),
  layout({
    title: `Not found - ${siteTitle}`,
    canonical: `${origin}/404.html`,
    body: `
<article class="spec-page">
  <h1 class="page-title">Not found</h1>
  <p class="lede">No specification page at this path. Published directive families live under
  <code>${esc(origin)}/&lt;family&gt;/v0.1</code> (and sibling <code>.graphql</code>).</p>
  <p><a href="/">Back to ${esc(siteTitle)}</a></p>
</article>
`,
  }),
);

writeFileSync(join(outDir, '_redirects'), redirects.join('\n') + '\n');
writeFileSync(
  join(outDir, '_headers'),
  `/*.graphql
  Content-Type: text/plain; charset=utf-8
  Access-Control-Allow-Origin: *

/*.md
  Content-Type: text/markdown; charset=utf-8
  Access-Control-Allow-Origin: *
  Link: </llms.txt>; rel="describedby"

/llms.txt
  Content-Type: text/markdown; charset=utf-8
  Access-Control-Allow-Origin: *

/
  Access-Control-Allow-Origin: *
`,
);

console.log(`Wrote ${families.length} families + llms.txt to ${outDir}`);
