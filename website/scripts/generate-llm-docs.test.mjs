import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileMdx } from 'nextra/compile';
import {
  buildPagePromptContext,
  buildPrompt,
  getToolbarSkillHref,
} from '../src/components/v2-copy-agent-prompt-builder.mjs';
import {
  API_TERMS,
  CONCEPTS,
  DIRECTIVES,
  PROTOCOLS,
} from '../src/components/v2-directive-ref-terms.mjs';
import { copySkillTree, rewriteInternalLinks, rewriteInternalUrl } from './generate-llm-docs.mjs';
import { remarkKeepFileLinks } from './remark-keep-file-links.mjs';

const PROD_BASE = 'https://graphql-mesh.dev';
const PREVIEW_BASE = 'https://pr-9905.graphql-mesh-ai3.pages.dev';

test('rewriteInternalUrl rewrites /v2 pages to base-path-aware Markdown twins', () => {
  const routes = new Set(['/v2', '/v2/protocols/sql', '/v2/directives', '/v2/ai/agent-flow']);

  assert.equal(
    rewriteInternalUrl('/v2/protocols/sql', PROD_BASE, routes),
    `${PROD_BASE}/v2/protocols/sql.md`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/protocols/sql', PREVIEW_BASE, routes),
    `${PREVIEW_BASE}/v2/protocols/sql.md`,
  );
  assert.equal(rewriteInternalUrl('/v2', PROD_BASE, routes), `${PROD_BASE}/v2.md`);
  assert.equal(
    rewriteInternalUrl('/v2#enhance-an-existing-federation', PROD_BASE, routes),
    `${PROD_BASE}/v2.md#enhance-an-existing-federation`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/directives#connect', PROD_BASE, routes),
    `${PROD_BASE}/v2/directives.md#connect`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/protocols/sql?tab=1#dialects', PROD_BASE, routes),
    `${PROD_BASE}/v2/protocols/sql.md?tab=1#dialects`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/protocols/sql.md', PROD_BASE, routes),
    `${PROD_BASE}/v2/protocols/sql.md`,
  );
});

test('rewriteInternalUrl keeps non-twin internal paths base-path-aware without .md', () => {
  const routes = new Set(['/v2', '/v2/paths/hand-write']);

  assert.equal(
    rewriteInternalUrl('/skills/mesh-v2-directive-first/SKILL.md', PROD_BASE, routes),
    `${PROD_BASE}/skills/mesh-v2-directive-first/SKILL.md`,
  );
  assert.equal(rewriteInternalUrl('/llms.txt', PROD_BASE, routes), `${PROD_BASE}/llms.txt`);
  assert.equal(
    rewriteInternalUrl('/assets/docs/example.png', PROD_BASE, routes),
    `${PROD_BASE}/assets/docs/example.png`,
  );
  assert.equal(rewriteInternalUrl('/v1', PROD_BASE, routes), `${PROD_BASE}/v1`);
  assert.equal(
    rewriteInternalUrl('/v1/schema-extensions#sdk', PROD_BASE, routes),
    `${PROD_BASE}/v1/schema-extensions#sdk`,
  );
  assert.equal(rewriteInternalUrl('/docs', PROD_BASE, routes), `${PROD_BASE}/docs`);
  // Section directory without an index.mdx twin does not get a broken .md suffix
  assert.equal(rewriteInternalUrl('/v2/paths', PROD_BASE, routes), `${PROD_BASE}/v2/paths`);
});

test('rewriteInternalUrl avoids duplicating basePath and leaves non-root URLs untouched', () => {
  const routes = new Set(['/v2/protocols/sql']);

  assert.equal(
    rewriteInternalUrl('/subpath/v2/protocols/sql', 'https://example.com/subpath', routes),
    'https://example.com/subpath/v2/protocols/sql.md',
  );
  assert.equal(
    rewriteInternalUrl('https://specs.graphql-mesh.dev/llms.txt', PROD_BASE, routes),
    'https://specs.graphql-mesh.dev/llms.txt',
  );
  assert.equal(rewriteInternalUrl('//example.com/foo', PROD_BASE, routes), '//example.com/foo');
  assert.equal(rewriteInternalUrl('#section', PROD_BASE, routes), '#section');
  assert.equal(rewriteInternalUrl('./local.md', PROD_BASE, routes), './local.md');
});

test('rewriteInternalLinks rewrites Markdown, multiline, inline-code labels, images, and JSX href while skipping code', () => {
  const routes = new Set(['/v2', '/v2/protocols/sql', '/v2/guides/migration', '/v2/ai/agent-flow']);
  const input = [
    'Full shapes: [SQL protocol](/v2/protocols/sql) and [`/v2`](/v2).',
    'Load [`mesh-v2-directive-first`](/skills/mesh-v2-directive-first/SKILL.md) or [`llms.txt`](/llms.txt).',
    'Start at [Mesh',
    'Migration](/v2/guides/migration) or see [local](#local).',
    '![Diagram](/assets/diagram.png)',
    'Inline code example: `[SQL](/v2/protocols/sql)` and `href="/v2/protocols/sql"`.',
    '<Cards.Card arrow title="SQL" href="/v2/protocols/sql" />',
    '```mdx',
    '[Do not rewrite](/v2/protocols/sql)',
    '<Cards.Card href="/v2/ai/agent-flow" />',
    '```',
    '~~~graphql',
    '# /v2/protocols/sql [unchanged](/v2/protocols/sql)',
    '~~~',
    'After fence: [Agent flow](/v2/ai/agent-flow).',
  ].join('\n');

  const expected = [
    `Full shapes: [SQL protocol](${PROD_BASE}/v2/protocols/sql.md) and [\`/v2\`](${PROD_BASE}/v2.md).`,
    `Load [\`mesh-v2-directive-first\`](${PROD_BASE}/skills/mesh-v2-directive-first/SKILL.md) or [\`llms.txt\`](${PROD_BASE}/llms.txt).`,
    'Start at [Mesh',
    `Migration](${PROD_BASE}/v2/guides/migration.md) or see [local](#local).`,
    `![Diagram](${PROD_BASE}/assets/diagram.png)`,
    'Inline code example: `[SQL](/v2/protocols/sql)` and `href="/v2/protocols/sql"`.',
    `<Cards.Card arrow title="SQL" href="${PROD_BASE}/v2/protocols/sql.md" />`,
    '```mdx',
    '[Do not rewrite](/v2/protocols/sql)',
    '<Cards.Card href="/v2/ai/agent-flow" />',
    '```',
    '~~~graphql',
    '# /v2/protocols/sql [unchanged](/v2/protocols/sql)',
    '~~~',
    `After fence: [Agent flow](${PROD_BASE}/v2/ai/agent-flow.md).`,
  ].join('\n');

  assert.equal(rewriteInternalLinks(input, PROD_BASE, routes), expected);
});

test('generated agent-flow.md twin rewrites links against its own canonical base URL (prod or preview)', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const agentFlowTwin = path.resolve(__dirname, '../public/v2/ai/agent-flow.md');
  assert.ok(
    fs.existsSync(agentFlowTwin),
    'missing generated public/v2/ai/agent-flow.md; run "yarn generate:llm-docs" first',
  );

  const content = fs.readFileSync(agentFlowTwin, 'utf8');
  const canonicalMatch = /^canonical:\s*"([^"]+)"/m.exec(content);
  assert.ok(canonicalMatch, 'expected canonical frontmatter in agent-flow.md');
  const base = canonicalMatch[1].replace(/\/v2\/ai\/agent-flow$/, '');

  assert.ok(content.includes(`${base}/v2/protocols/sql.md`));
  assert.ok(content.includes(`${base}/skills/mesh-v2-directive-first/SKILL.md`));
  assert.ok(content.includes(`${base}/llms.txt`));
  assert.doesNotMatch(content, /\]\(\/v2\/protocols\/sql\)/);
});

test('rewriteInternalLinks on agent-flow.mdx works for both production and root-mounted preview bases', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(
    path.resolve(__dirname, '../src/content/v2/ai/agent-flow.mdx'),
    'utf8',
  );
  const routes = new Set(['/v2/protocols/sql', '/v2/examples/music-store', '/v2/paths/hand-write']);

  for (const base of [PROD_BASE, PREVIEW_BASE]) {
    const out = rewriteInternalLinks(src, base, routes);
    assert.ok(out.includes(`${base}/v2/protocols/sql.md`), `${base} missing sql.md`);
    assert.ok(
      out.includes(`${base}/skills/mesh-v2-directive-first/SKILL.md`),
      `${base} missing skill link`,
    );
    assert.ok(out.includes(`${base}/llms.txt`), `${base} missing llms.txt link`);
    assert.doesNotMatch(out, /\]\(\/v2\/protocols\/sql\)/);
  }
});

const resolveProd = p => `${PROD_BASE}${p}`;

test('buildPrompt keeps general overview and general links on /v2 intro only', () => {
  const intro = buildPrompt('/v2', 'GraphQL Mesh', undefined, resolveProd);
  const sql = buildPrompt('/v2/protocols/sql', 'SQL', undefined, resolveProd);

  assert.notEqual(intro, sql);
  assert.match(intro, /^You are working with GraphQL Mesh\./);
  assert.doesNotMatch(intro, /Mesh v2/);
  assert.doesNotMatch(intro, /equal weight|good starting path/i);
  assert.match(intro, /Generate, Hand-write, Generate-then-edit/);
  assert.match(intro, /prefer Hand-write selective \.graphql subgraph SDL first/i);
  assert.match(intro, /https:\/\/specs\.graphql-mesh\.dev\//);
  assert.match(intro, /1\. This page \(GraphQL Mesh\): https:\/\/graphql-mesh\.dev\/v2\.md/);
  assert.match(intro, /Site index for LLMs: https:\/\/graphql-mesh\.dev\/llms\.txt$/m);
  assert.match(intro, /mesh-v2-directive-first\/SKILL\.md/);
  const genPos = intro.indexOf('/v2/paths/generate.md');
  const handPos = intro.indexOf('/v2/paths/hand-write.md');
  const editPos = intro.indexOf('/v2/paths/generate-then-edit.md');
  assert.ok(genPos > 0 && handPos > genPos && editPos > handPos);

  // Protocol page must not carry the general overview paragraph, unrelated skills, or agent-flow links
  assert.doesNotMatch(sql, /equal weight|good starting path|three authoring paths/i);
  assert.doesNotMatch(sql, /agent-flow/);
  assert.doesNotMatch(sql, /agent-skills/);
  assert.doesNotMatch(sql, /mesh-v2-directive-first/);
  assert.doesNotMatch(sql, /Validate with mesh-compose/);
  assert.match(sql, /1\. This page \(SQL\): https:\/\/graphql-mesh\.dev\/v2\/protocols\/sql\.md/);
  assert.match(sql, /https:\/\/specs\.graphql-mesh\.dev\/sql\/v0\.1/);
  assert.match(sql, /https:\/\/specs\.graphql-mesh\.dev\/core\/v0\.1/);
  assert.match(sql, /federation\/v2\.6/);
  assert.match(sql, /mesh-compose/);
  assert.match(sql, /@graphql-mesh\/transport-sql/);
  assert.match(sql, /https:\/\/graphql-mesh\.dev\/v2\/protocols\.md/);
  assert.match(sql, /https:\/\/graphql-mesh\.dev\/v2\/directives\.md/);
  assert.match(sql, /Site index for LLMs: https:\/\/graphql-mesh\.dev\/llms\.txt$/m);
});

test('buildPrompt gives every protocol page its own family spec URL without unrelated links', () => {
  const cases = [
    [
      '/v2/protocols/sql',
      ['https://specs.graphql-mesh.dev/sql/v0.1', 'https://specs.graphql-mesh.dev/core/v0.1'],
    ],
    [
      '/v2/protocols/protobuf',
      ['https://specs.graphql-mesh.dev/protobuf/v0.1', 'https://specs.graphql-mesh.dev/core/v0.1'],
    ],
    [
      '/v2/protocols/thrift',
      ['https://specs.graphql-mesh.dev/thrift/v0.1', 'https://specs.graphql-mesh.dev/core/v0.1'],
    ],
    [
      '/v2/protocols/mongo',
      ['https://specs.graphql-mesh.dev/mongo/v0.1', 'https://specs.graphql-mesh.dev/core/v0.1'],
    ],
    [
      '/v2/protocols/neo4j',
      ['https://specs.graphql-mesh.dev/neo4j/v0.1', 'https://specs.graphql-mesh.dev/core/v0.1'],
    ],
    ['/v2/protocols/http-rest', ['https://specs.apollo.dev/connect']],
    [
      '/v2/protocols/graphql',
      [
        'https://graphql.github.io/graphql-federation-spec/',
        'https://specs.graphql-mesh.dev/core/v0.1',
      ],
    ],
  ];

  for (const [route, expectedSpecs] of cases) {
    const prompt = buildPrompt(route, undefined, undefined, resolveProd);
    for (const spec of expectedSpecs) {
      assert.ok(prompt.includes(spec), `${route} missing spec ${spec}`);
    }
    assert.doesNotMatch(prompt, /agent-flow|agent-skills|mesh-v2-directive-first/);
    assert.ok(prompt.includes(`1. This page (${route}): ${PROD_BASE}${route}.md`));
    assert.ok(prompt.trimEnd().includes(`Site index for LLMs: ${PROD_BASE}/llms.txt`));
  }
});

test('buildPrompt scopes validation line to paths/compose/serve and migration skill to migration pages', () => {
  for (const route of ['/v2/paths/hand-write', '/v2/compose', '/v2/serve/hive-gateway']) {
    const prompt = buildPrompt(route, undefined, undefined, resolveProd);
    assert.match(prompt, /Validate with mesh-compose/);
    assert.doesNotMatch(prompt, /protocols have equal weight/i);
  }

  const migration = buildPrompt(
    '/v2/guides/migration/from-v0-v1',
    'From Mesh v0 / v1',
    undefined,
    resolveProd,
  );
  assert.match(migration, /mesh-v2-migration\/SKILL\.md/);
  assert.doesNotMatch(migration, /mesh-v2-directive-first/);
  assert.match(migration, /\/v2\/guides\/migration\.md/);
  assert.doesNotMatch(migration, /Validate with mesh-compose/);

  const directives = buildPagePromptContext('/v2/directives', 'Directives', undefined, resolveProd);
  assert.equal(directives.skills.length, 0);
  assert.ok(!directives.related.some(r => r.href.includes('agent-flow')));

  const example = buildPagePromptContext('/v2/examples/fhir', 'FHIR', undefined, resolveProd);
  assert.equal(example.skills.length, 0);
  assert.ok(!example.related.some(r => r.href.includes('agent-flow')));
  assert.ok(example.specs.some(s => s.href === 'https://specs.apollo.dev/connect'));
});

test('buildPrompt gives /v2/registry Hive and GraphOS links plus example specs only', () => {
  const prompt = buildPrompt('/v2/registry', 'Publish to a registry', undefined, resolveProd);
  const ctx = buildPagePromptContext(
    '/v2/registry',
    'Publish to a registry',
    undefined,
    resolveProd,
  );

  assert.equal(ctx.skills.length, 0);
  assert.deepEqual(
    ctx.specs.map(s => s.href),
    ['https://specs.apollo.dev/connect', 'https://graphql.github.io/graphql-federation-spec/'],
  );
  assert.deepEqual(
    ctx.related.map(r => r.href),
    [`${PROD_BASE}/v2/serve/hive-gateway.md`, `${PROD_BASE}/v2/serve/apollo-router.md`],
  );
  assert.match(prompt, /1\. This page .*\/v2\/registry\.md/);
  assert.match(prompt, /Site index for LLMs: https:\/\/graphql-mesh\.dev\/llms\.txt$/m);
  assert.doesNotMatch(
    prompt,
    /agent-flow|agent-skills|mesh-v2-directive-first|protocols have equal weight/i,
  );
});

test('buildPrompt handles split registry and serve pages with matching single skills', () => {
  const cases = [
    [
      '/v2/registry/apollo-graphos',
      'Publish to Apollo GraphOS',
      'mesh-v2-publish-apollo-graphos',
      '/v2/serve/apollo-router.md',
    ],
    [
      '/v2/registry/hive-console',
      'Publish to Hive Console',
      'mesh-v2-publish-hive-console',
      '/v2/registry/hive-console/external-composition.md',
    ],
    [
      '/v2/registry/hive-console/external-composition',
      'External composition for Hive Console',
      'mesh-v2-hive-external-composition',
      '/v2/registry/hive-console.md',
    ],
    [
      '/v2/serve/apollo-router',
      'Apollo Router',
      'mesh-v2-serve-apollo-router',
      '/v2/serve-subgraph.md',
    ],
    [
      '/v2/serve/hive-gateway',
      'Hive Gateway',
      'mesh-v2-serve-hive-gateway',
      '/v2/serve-subgraph.md',
    ],
  ];

  for (const [route, title, skillName, expectedRelated] of cases) {
    const ctx = buildPagePromptContext(route, title, undefined, resolveProd);
    assert.equal(ctx.skills.length, 1, `${route} should point to 1 skill`);
    assert.equal(ctx.skills[0].href, `${PROD_BASE}/skills/${skillName}/SKILL.md`);
    assert.ok(ctx.related.some(r => r.href.endsWith(expectedRelated)));
    assert.equal(getToolbarSkillHref(route), `/skills/${skillName}/SKILL.md`);

    const prompt = buildPrompt(route, title, undefined, resolveProd);
    assert.ok(prompt.includes(`Use the skill ${skillName}`), `${route} prompt names skill`);
    assert.ok(
      prompt.includes(`/skills/${skillName}/SKILL.md`),
      `${route} prompt includes skill URL`,
    );
  }
});

test('generated llms.txt orders Build your Subgraph paths as Generate -> Hand-write -> Generate-then-edit', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const llmsPath = path.resolve(__dirname, '../public/llms.txt');
  assert.ok(
    fs.existsSync(llmsPath),
    'missing generated public/llms.txt; run "yarn generate:llm-docs" first',
  );

  const content = fs.readFileSync(llmsPath, 'utf8');
  const genIdx = content.indexOf('/v2/paths/generate.md');
  const handIdx = content.indexOf('/v2/paths/hand-write.md');
  const editIdx = content.indexOf('/v2/paths/generate-then-edit.md');
  assert.ok(genIdx > 0 && handIdx > genIdx && editIdx > handIdx);
});

test('getToolbarSkillHref routes migration pages to mesh-v2-migration and multi/no-skill pages to /v2/ai/agent-skills', () => {
  assert.equal(getToolbarSkillHref('/v2/guides/migration'), '/skills/mesh-v2-migration/SKILL.md');
  assert.equal(
    getToolbarSkillHref('/v2/guides/migration/from-v0-v1'),
    '/skills/mesh-v2-migration/SKILL.md',
  );
  assert.equal(
    getToolbarSkillHref('/v2/guides/migration/from-stitching'),
    '/skills/mesh-v2-migration/SKILL.md',
  );
  assert.equal(getToolbarSkillHref('/v2'), '/skills/mesh-v2-directive-first/SKILL.md');
  assert.equal(
    getToolbarSkillHref('/v2/paths/hand-write'),
    '/skills/mesh-v2-directive-first/SKILL.md',
  );
  assert.equal(getToolbarSkillHref('/v2/ai'), '/v2/ai/agent-skills');
  assert.equal(getToolbarSkillHref('/v2/ai/agent-skills'), '/v2/ai/agent-skills');
  assert.equal(getToolbarSkillHref('/v2/protocols/sql'), '/v2/ai/agent-skills');
  assert.equal(getToolbarSkillHref('/v2/registry'), '/v2/ai/agent-skills');
});

test('website workflow sets SITE_URL to production on master and to the PR preview origin otherwise', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const workflow = fs.readFileSync(
    path.resolve(__dirname, '../../.github/workflows/website.yml'),
    'utf8',
  );
  const entry = /SITE_URL:([\s\S]*?\}\})/.exec(workflow);
  assert.ok(entry, 'expected a SITE_URL entry in website.yml');
  const expression = entry[1].replace(/\s+/g, ' ');
  assert.match(expression, /github\.event_name == 'pull_request'/);
  assert.match(
    expression,
    /format\('https:\/\/pr-\{0\}\.graphql-mesh-ai3\.pages\.dev', github\.event\.pull_request\.number\)/,
  );
  assert.match(expression, /\|\| 'https:\/\/graphql-mesh\.dev'/);
  assert.doesNotMatch(expression, /github\.ref == 'refs\/heads\/master'/);
  assert.doesNotMatch(expression, /\|\| ''/);
});

test('generated llms.txt links all point at the same origin as the generated twin canonical', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const llmsPath = path.resolve(__dirname, '../public/llms.txt');
  const twinPath = path.resolve(__dirname, '../public/v2/ai/agent-flow.md');
  assert.ok(
    fs.existsSync(llmsPath) && fs.existsSync(twinPath),
    'missing generated llms.txt or agent-flow.md; run "yarn generate:llm-docs" first',
  );

  const canonical = /^canonical:\s*"([^"]+)"/m.exec(fs.readFileSync(twinPath, 'utf8'));
  assert.ok(canonical, 'expected canonical frontmatter in agent-flow.md');
  const origin = new URL(canonical[1]).origin;

  const links = [...fs.readFileSync(llmsPath, 'utf8').matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map(
    m => new URL(m[1]),
  );
  const own = links.filter(u => u.pathname.startsWith('/v2') || u.pathname.startsWith('/skills'));
  assert.ok(own.length > 0);
  for (const u of own) {
    assert.equal(u.origin, origin, `${u.href} should use ${origin}`);
  }
});

test('default OG and Twitter metadata use the production OG image and a large summary card', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const metadata = fs.readFileSync(path.resolve(__dirname, '../src/app/metadata.tsx'), 'utf8');
  assert.match(metadata, /ogImageUrl = 'https:\/\/graphql-mesh\.dev\/graphql-mesh-og\.png'/);
  assert.match(metadata, /openGraph:[\s\S]*url: ogImageUrl/);
  assert.match(
    metadata,
    /twitter:[\s\S]*site: '@ardatanrikulu'[\s\S]*card: 'summary_large_image'[\s\S]*images: \[ogImageUrl\]/,
  );

  const png = fs.readFileSync(path.resolve(__dirname, '../public/graphql-mesh-og.png'));
  assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test('generated llms-full.txt concatenates v2 Markdown twins', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const fullPath = path.resolve(__dirname, '../public/llms-full.txt');
  const twinPath = path.resolve(__dirname, '../public/v2/ai/agent-flow.md');
  assert.ok(
    fs.existsSync(fullPath) && fs.existsSync(twinPath),
    'missing generated llms-full.txt or agent-flow.md; run "yarn generate:llm-docs" first',
  );
  const full = fs.readFileSync(fullPath, 'utf8');
  const twin = fs.readFileSync(twinPath, 'utf8').trim();
  assert.ok(full.includes(twin.slice(0, 120)), 'llms-full should include agent-flow twin content');
  const siteUrl = (process.env.SITE_URL || 'https://graphql-mesh.dev').replace(/\/$/, '');
  // Literal includes: SITE_URL may contain regex metacharacters (e.g. [::1]).
  assert.ok(full.includes(`canonical: ${JSON.stringify(`${siteUrl}/v2`)}`));
});

test('collect-changelogs and next config expose dated /changelogs timeline', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const nextConfig = fs.readFileSync(path.resolve(__dirname, '../next.config.js'), 'utf8');
  assert.match(nextConfig, /'\/changelog': '\/changelogs'/);
  assert.doesNotMatch(nextConfig, /'\/changelogs\/compose-cli': '\/changelogs'/);
  assert.doesNotMatch(nextConfig, /'\/changelogs\/stitch': '\/changelogs'/);
  assert.doesNotMatch(nextConfig, /'\/changelogs\/legacy\/:path\*': '\/changelogs'/);
  assert.doesNotMatch(nextConfig, /'\/changelogs\/plugins\/:path\*': '\/changelogs'/);
  assert.doesNotMatch(nextConfig, /'\/changelogs':\s*'\/changelogs\//);
  assert.ok(
    fs.existsSync(path.resolve(__dirname, '../scripts/collect-changelogs.mjs')),
    'collect-changelogs.mjs missing',
  );
  const indexPage = fs.readFileSync(
    path.resolve(__dirname, '../src/app/changelogs/page.tsx'),
    'utf8',
  );
  assert.match(indexPage, /manifest\.entries/);
  assert.match(indexPage, /Changelogs by date/);
  assert.doesNotMatch(indexPage, /permanentRedirect/);
  const collect = fs.readFileSync(
    path.resolve(__dirname, '../scripts/collect-changelogs.mjs'),
    'utf8',
  );
  assert.match(collect, /github-releases-dated/);
  assert.match(collect, /isDatedReleaseTag/);
  assert.match(collect, /buildPackageChangelogIndex/);
  const websiteWorkflow = fs.readFileSync(
    path.resolve(__dirname, '../../.github/workflows/website.yml'),
    'utf8',
  );
  assert.match(websiteWorkflow, /workflow_run\.run_attempt/);
  assert.match(websiteWorkflow, /run_started_at/);
  assert.doesNotMatch(websiteWorkflow, /index\("success"\)/);
  assert.match(websiteWorkflow, /workflow_run\.conclusion == 'cancelled'/);
  assert.match(websiteWorkflow, /published_at/);
  assert.match(websiteWorkflow, /run_started_at/);
  assert.match(websiteWorkflow, /mesh-aggregate:/);
  assert.match(websiteWorkflow, /mesh-aggregate-run:/);
  assert.doesNotMatch(websiteWorkflow, /the-guild-org\/shared-config\/setup@v1/);
  assert.match(
    websiteWorkflow,
    /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
  );
  assert.match(
    websiteWorkflow,
    /github\.event_name == 'pull_request' && github\.sha \|\| 'master'/,
  );
  assert.match(websiteWorkflow, /publication-\$\{\{ github\.run_id \}\}/);
  assert.match(websiteWorkflow, /needs\.publication\.outputs\.published == 'true'/);
  assert.match(websiteWorkflow, /format\('\{0\}-production', github\.workflow\)/);
  const publicationAt = websiteWorkflow.indexOf('publication:');
  const deploymentAt = websiteWorkflow.indexOf('deployment:');
  const productionAt = websiteWorkflow.indexOf("format('{0}-production', github.workflow)");
  assert.ok(publicationAt >= 0 && deploymentAt > publicationAt);
  assert.ok(productionAt > deploymentAt);
  const detailPage = fs.readFileSync(
    path.resolve(__dirname, '../src/app/changelogs/[...slug]/page.tsx'),
    'utf8',
  );
  assert.match(detailPage, /Aggregate release notes from GitHub Releases \(changesets\)\./);
  assert.match(detailPage, /packageForChangelogSlug/);
  assert.match(detailPage, /No changelog entries for this package/);
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  assert.match(pkg.scripts.build, /collect-changelogs/);
  assert.match(pkg.scripts.dev, /collect-changelogs/);
  assert.match(pkg.scripts.analyze, /collect-changelogs/);
});

test('generated routes do not double-nest section paths under /v2', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const llmsPath = path.resolve(__dirname, '../public/llms.txt');
  assert.ok(
    fs.existsSync(llmsPath),
    'missing generated public/llms.txt; run yarn generate:llm-docs',
  );
  const body = fs.readFileSync(llmsPath, 'utf8');
  assert.doesNotMatch(body, /\/v2\/guides\/migration\/guides\/migration/);
  assert.match(body, /\/v2\/guides\/migration\/from-v0-v1\.md/);
});

test('v0 and v1 Markdown twins carry a superseded-version banner', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const v0 = path.resolve(__dirname, '../public/docs.md');
  const v1 = path.resolve(__dirname, '../public/v1.md');
  assert.ok(
    fs.existsSync(v0) && fs.existsSync(v1),
    'missing docs.md/v1.md; run yarn generate:llm-docs',
  );
  for (const file of [v0, v1]) {
    const body = fs.readFileSync(file, 'utf8');
    assert.match(body, /superseded/i);
    assert.match(body, /\/v2\/guides\/migration\.md/);
  }
});

test('For Agents menu resolves absolute URLs, limits page prompts to /v2 routes, and clears stale fallback text', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const menu = fs.readFileSync(
    path.resolve(__dirname, '../src/components/for-agents-menu.tsx'),
    'utf8',
  );
  assert.match(menu, /new URL\(path, window\.location\.origin\)\.href/);
  assert.match(menu, /buildPrompt\([\s\S]*resolveAbsoluteUrl[\s\S]*\)/);
  assert.match(menu, /pathname === '\/v2' \|\| pathname\.startsWith\('\/v2\/'\)/);
  assert.match(menu, /\{hasPagePrompt \? \(/);
  assert.match(menu, /setFallbackText\(null\);\s*setStatus\('idle'\);[\s\S]*\[pathname\]/);

  const refs = fs.readFileSync(
    path.resolve(__dirname, '../src/components/v2-directive-ref.tsx'),
    'utf8',
  );
  assert.match(refs, /group-hover\/ref:block group-focus-visible\/ref:block/);
});

test('published skills keep shell commands runnable and document the Router 2.15 Connect gate', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillsDir = path.resolve(__dirname, '../skills');
  for (const name of fs.readdirSync(skillsDir)) {
    const body = fs.readFileSync(path.join(skillsDir, name, 'SKILL.md'), 'utf8');
    assert.doesNotMatch(body, /< \w[\w-]* >/, `${name} has a spaced placeholder like "< name >"`);
    assert.match(body, /^name: .+\n(?:description: [\s\S]+?)---/m, `${name} needs frontmatter`);
    assert.match(
      body,
      /metadata:\n\s+version: ['"]\d+\.\d+\.\d+['"]/m,
      `${name} needs metadata.version`,
    );
    assert.match(body, /Use\s+this skill when:/, `${name} needs activation triggers`);
  }

  const router = fs.readFileSync(
    path.join(skillsDir, 'mesh-v2-serve-apollo-router', 'SKILL.md'),
    'utf8',
  );
  assert.match(router, /preview_connect_v0_4: true/);
  assert.match(router, /2\.16\.0/);

  const hive = fs.readFileSync(
    path.join(skillsDir, 'mesh-v2-publish-hive-console', 'SKILL.md'),
    'utf8',
  );
  assert.match(hive, /If it is registered, continue/);
});

test('scenario skills ship validation and troubleshooting references; directive-first ships depth refs', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillsDir = path.resolve(__dirname, '../skills');
  const scenarioSkills = [
    'mesh-v2-migration',
    'mesh-v2-publish-apollo-graphos',
    'mesh-v2-publish-hive-console',
    'mesh-v2-hive-external-composition',
    'mesh-v2-serve-apollo-router',
    'mesh-v2-serve-hive-gateway',
  ];
  for (const name of scenarioSkills) {
    assert.ok(
      fs.existsSync(path.join(skillsDir, name, 'references', 'validation.md')),
      `${name} missing references/validation.md`,
    );
    assert.ok(
      fs.existsSync(path.join(skillsDir, name, 'references', 'troubleshooting.md')),
      `${name} missing references/troubleshooting.md`,
    );
  }
  for (const ref of ['selection-and-binders.md', 'entity-patterns.md', 'compose-errors.md']) {
    assert.ok(
      fs.existsSync(path.join(skillsDir, 'mesh-v2-directive-first', 'references', ref)),
      `mesh-v2-directive-first missing references/${ref}`,
    );
  }
});

test('copySkillTree publishes SKILL.md and references/ together', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillsDir = path.resolve(__dirname, '../skills');
  const tmpRoot = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), '.tmp-skill-copy-'));
  try {
    const src = path.join(skillsDir, 'mesh-v2-directive-first');
    const dest = path.join(tmpRoot, 'mesh-v2-directive-first');
    copySkillTree(src, dest);
    assert.ok(fs.existsSync(path.join(dest, 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(dest, 'references', 'selection-and-binders.md')));
    assert.ok(fs.existsSync(path.join(dest, 'references', 'entity-patterns.md')));
    assert.ok(fs.existsSync(path.join(dest, 'references', 'compose-errors.md')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('hover reference dictionary terms all have plain-ASCII descriptions and valid target pages and anchors', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const contentRoot = path.resolve(__dirname, '../src/content/v2');

  const routeToFile = new Map();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('_')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.mdx')) {
        let rel = path
          .relative(contentRoot, full)
          .replace(/\\/g, '/')
          .replace(/\.mdx$/, '');
        if (rel === 'index') routeToFile.set('/v2', full);
        else if (rel.endsWith('/index'))
          routeToFile.set(`/v2/${rel.slice(0, -'/index'.length)}`, full);
        else routeToFile.set(`/v2/${rel}`, full);
      }
    }
  };
  walk(contentRoot);

  const anchorsCache = new Map();
  const getAnchors = filePath => {
    if (anchorsCache.has(filePath)) return anchorsCache.get(filePath);
    const raw = fs.readFileSync(filePath, 'utf8');
    const anchors = new Set();
    let inFence = false;
    for (const line of raw.split('\n')) {
      if (/^\s*(`{3,}|~{3,})/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      for (const m of line.matchAll(/<a\s+id="([^"]+)"/g)) {
        anchors.add(m[1]);
      }
      const h = /^#{1,6}\s+(.+)$/.exec(line);
      if (h) {
        const cleaned = h[1]
          .replace(/`([^`]+)`/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/[*_~]/g, '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '')
          .replace(/\s+/g, '-')
          .replace(/^-+|-+$/g, '');
        if (cleaned) anchors.add(cleaned);
      }
    }
    anchorsCache.set(filePath, anchors);
    return anchors;
  };

  const entries = [
    ...Object.entries(DIRECTIVES).map(([k, v]) => ({
      group: 'DIRECTIVES',
      key: k,
      label: v.label,
      description: v.description,
      href: `/v2/directives#${v.anchor}`,
    })),
    ...Object.entries(API_TERMS).map(([k, v]) => ({
      group: 'API_TERMS',
      key: k,
      label: v.label,
      description: v.description,
      href: v.href,
    })),
    ...Object.entries(CONCEPTS).map(([k, v]) => ({
      group: 'CONCEPTS',
      key: k,
      label: v.label,
      description: v.description,
      href: v.href,
    })),
    ...Object.entries(PROTOCOLS).map(([k, v]) => ({
      group: 'PROTOCOLS',
      key: k,
      label: v.label,
      description: v.description,
      href: `/v2/protocols/${v.slug}`,
    })),
  ];

  assert.ok(entries.length > 0);
  for (const item of entries) {
    const id = `${item.group}.${item.key}`;
    assert.equal(typeof item.label, 'string', `${id} missing label`);
    assert.ok(item.label.trim().length > 0, `${id} empty label`);
    assert.equal(typeof item.description, 'string', `${id} missing description`);
    assert.ok(item.description.trim().length > 0, `${id} empty description`);
    assert.doesNotMatch(item.description, /[^\x20-\x7e]/, `${id} description must be plain ASCII`);
    assert.doesNotMatch(item.label, /[^\x20-\x7e]/, `${id} label must be plain ASCII`);
    assert.doesNotMatch(item.description, /fusion/i, `${id} description must not mention Fusion`);

    if (item.href.startsWith('https://')) {
      assert.doesNotThrow(() => new URL(item.href), `${id} invalid external URL ${item.href}`);
    } else {
      assert.ok(item.href.startsWith('/v2'), `${id} unexpected internal href ${item.href}`);
      const [routePart, anchor] = item.href.split('#');
      const normalizedRoute = routePart.replace(/\/+$/, '');
      const targetFile = routeToFile.get(normalizedRoute);
      assert.ok(targetFile, `${id} links to missing route ${normalizedRoute}`);
      if (anchor) {
        const anchors = getAnchors(targetFile);
        assert.ok(
          anchors.has(anchor),
          `${id} links to missing anchor #${anchor} in ${normalizedRoute}`,
        );
      }
    }
  }
});

test('Nextra strips .md from root-relative links, and the keep-file-links plugin restores it', async () => {
  const source =
    '[skill](/skills/mesh-v2-migration/SKILL.md) [twin](/v2/protocols/sql.md#top) [rel](./page.md#h) [page](/v2/guides/foo)';
  const hrefsOf = out => [...out.matchAll(/href: "([^"]*)"/g)].map(m => m[1]);

  const stripped = hrefsOf(await compileMdx(source, { mdxOptions: { remarkPlugins: [] } }));
  assert.deepEqual(stripped, [
    '/skills/mesh-v2-migration/SKILL',
    '/v2/protocols/sql#top',
    './page#h',
    '/v2/guides/foo',
  ]);

  const kept = hrefsOf(
    await compileMdx(source, { mdxOptions: { remarkPlugins: [remarkKeepFileLinks] } }),
  );
  assert.deepEqual(kept, [
    '/skills/mesh-v2-migration/SKILL.md',
    '/v2/protocols/sql.md#top',
    './page#h',
    '/v2/guides/foo',
  ]);
});

test('next.config.js registers the keep-file-links remark plugin so .md hrefs keep their suffix', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const config = fs.readFileSync(path.resolve(__dirname, '../next.config.js'), 'utf8');
  assert.match(config, /remarkKeepFileLinks/);
  assert.match(config, /remarkPlugins:\s*\[remarkKeepFileLinks\]/);
});
