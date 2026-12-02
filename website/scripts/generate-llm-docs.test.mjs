import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { rewriteInternalLinks, rewriteInternalUrl } from './generate-llm-docs.mjs';

const PROD_BASE = 'https://the-guild.dev/graphql/mesh';
const PREVIEW_BASE = 'https://preview-9905.pages.dev';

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
    rewriteInternalUrl('/graphql/mesh/v2/protocols/sql', PROD_BASE, routes),
    `${PROD_BASE}/v2/protocols/sql.md`,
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

test('generated agent-flow.md twin contains rewritten base-path-aware links when present', async () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const agentFlowTwin = path.resolve(__dirname, '../public/v2/ai/agent-flow.md');
  if (!fs.existsSync(agentFlowTwin)) return;

  const content = fs.readFileSync(agentFlowTwin, 'utf8');
  assert.match(content, /https:\/\/the-guild\.dev\/graphql\/mesh\/v2\/protocols\/sql\.md/);
  assert.match(
    content,
    /https:\/\/the-guild\.dev\/graphql\/mesh\/skills\/mesh-v2-directive-first\/SKILL\.md/,
  );
  assert.doesNotMatch(content, /\]\(\/v2\/protocols\/sql\)/);
});
