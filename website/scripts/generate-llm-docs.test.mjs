import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAgentPrompt } from '../src/lib/agent-prompt.mjs';
import { resolveSiteConfig, withBasePath } from '../src/lib/site-url.mjs';
import {
  rewriteInternalLinks,
  rewriteInternalUrl,
  transformMdxForTwin,
} from './generate-llm-docs.mjs';

const ROOT_PROD_BASE = 'https://graphql-mesh.dev';
const SUBPATH_PROD_BASE = 'https://the-guild.dev/graphql/mesh';
const PREVIEW_BASE = 'https://pr-9999.graphql-mesh-ai3.pages.dev';

test('resolveSiteConfig handles root production, subpath production, and PR preview URLs', () => {
  assert.deepEqual(resolveSiteConfig({}), {
    origin: 'https://graphql-mesh.dev',
    basePath: '',
    astroBase: '/',
    siteUrl: 'https://graphql-mesh.dev',
  });

  assert.deepEqual(resolveSiteConfig({ SITE_URL: SUBPATH_PROD_BASE }), {
    origin: 'https://the-guild.dev',
    basePath: '/graphql/mesh',
    astroBase: '/graphql/mesh',
    siteUrl: 'https://the-guild.dev/graphql/mesh',
  });

  assert.deepEqual(
    resolveSiteConfig({ SITE_URL: ROOT_PROD_BASE, SITE_BASE_PATH: '/graphql/mesh/' }),
    {
      origin: 'https://graphql-mesh.dev',
      basePath: '/graphql/mesh',
      astroBase: '/graphql/mesh',
      siteUrl: 'https://graphql-mesh.dev/graphql/mesh',
    },
  );
});

test('withBasePath prefixes root-relative URLs without double-prefixing', () => {
  assert.equal(withBasePath('/v2/examples/music-store', '/'), '/v2/examples/music-store');
  assert.equal(
    withBasePath('/v2/examples/music-store', '/graphql/mesh'),
    '/graphql/mesh/v2/examples/music-store',
  );
  assert.equal(
    withBasePath('/graphql/mesh/v2/examples/music-store', '/graphql/mesh'),
    '/graphql/mesh/v2/examples/music-store',
  );
  assert.equal(
    withBasePath('https://specs.graphql-mesh.dev/sql/v0.1#@sql', '/graphql/mesh'),
    'https://specs.graphql-mesh.dev/sql/v0.1#@sql',
  );
});

test('rewriteInternalUrl rewrites /v2 pages to base-path-aware Markdown twins', () => {
  const routes = new Set([
    '/v2',
    '/v2/examples/music-store',
    '/v2/examples/music-store/reviews-fets',
    '/v2/guides/migration',
  ]);

  assert.equal(
    rewriteInternalUrl('/v2/examples/music-store', ROOT_PROD_BASE, routes),
    `${ROOT_PROD_BASE}/v2/examples/music-store.md`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/examples/music-store', SUBPATH_PROD_BASE, routes),
    `${SUBPATH_PROD_BASE}/v2/examples/music-store.md`,
  );
  assert.equal(
    rewriteInternalUrl('/v2/examples/music-store', PREVIEW_BASE, routes),
    `${PREVIEW_BASE}/v2/examples/music-store.md`,
  );
  assert.equal(rewriteInternalUrl('/v2', SUBPATH_PROD_BASE, routes), `${SUBPATH_PROD_BASE}/v2.md`);
  assert.equal(
    rewriteInternalUrl('/v2#enhance-an-existing-federation', ROOT_PROD_BASE, routes),
    `${ROOT_PROD_BASE}/v2.md#enhance-an-existing-federation`,
  );
  assert.equal(
    rewriteInternalUrl('/graphql/mesh/v2/guides/migration', SUBPATH_PROD_BASE, routes),
    `${SUBPATH_PROD_BASE}/v2/guides/migration.md`,
  );
  assert.equal(
    rewriteInternalUrl('/skills/mesh-v2-directive-first/SKILL.md', SUBPATH_PROD_BASE, routes),
    `${SUBPATH_PROD_BASE}/skills/mesh-v2-directive-first/SKILL.md`,
  );
  assert.equal(
    rewriteInternalUrl('https://specs.graphql-mesh.dev/sql/v0.1#@sql', SUBPATH_PROD_BASE, routes),
    'https://specs.graphql-mesh.dev/sql/v0.1#@sql',
  );
});

test('rewriteInternalLinks preserves code fences and inline code spans', () => {
  const routes = new Set(['/v2', '/v2/examples/music-store', '/v2/guides/migration']);
  const input = [
    'See [Music Store](/v2/examples/music-store) and [`/v2`](/v2).',
    'Inline code: `[Migration](/v2/guides/migration)`.',
    '```mdx',
    '[Do not rewrite](/v2/guides/migration)',
    '```',
    'After fence: [Migration](/v2/guides/migration).',
  ].join('\n');

  const expected = [
    `See [Music Store](${SUBPATH_PROD_BASE}/v2/examples/music-store.md) and [\`/v2\`](${SUBPATH_PROD_BASE}/v2.md).`,
    'Inline code: `[Migration](/v2/guides/migration)`.',
    '```mdx',
    '[Do not rewrite](/v2/guides/migration)',
    '```',
    `After fence: [Migration](${SUBPATH_PROD_BASE}/v2/guides/migration.md).`,
  ].join('\n');

  assert.equal(rewriteInternalLinks(input, SUBPATH_PROD_BASE, routes), expected);
});

test('transformMdxForTwin resolves DirectiveRef to specs.graphql-mesh.dev and cleans JSX wrappers', () => {
  const routes = new Set(['/v2', '/v2/examples/music-store', '/v2/guides/migration']);
  const mdx = [
    "import { Callout, Cards } from '../../../components/mdx/Callout'",
    "import { DirectiveRef } from '../../../components/v2-directive-ref'",
    '',
    'Use <DirectiveRef name="sql" /> and <DirectiveRef name="protobuf__rpc" />.',
    '',
    '<Cards>',
    '  <Cards.Card arrow title="Music Store" href="/v2/examples/music-store" />',
    '</Cards>',
  ].join('\n');

  const out = transformMdxForTwin(mdx, ROOT_PROD_BASE, routes);
  assert.doesNotMatch(out, /^import /m);
  assert.match(out, /\[`@sql`\]\(https:\/\/specs\.graphql-mesh\.dev\/sql\/v0\.1#@sql\)/);
  assert.match(
    out,
    /\[`@protobuf__rpc`\]\(https:\/\/specs\.graphql-mesh\.dev\/protobuf\/v0\.1#@protobuf__rpc\)/,
  );
  assert.match(
    out,
    /- \[Music Store\]\(https:\/\/graphql-mesh\.dev\/v2\/examples\/music-store\.md\)/,
  );
});

test('buildAgentPrompt produces page-scoped base-path-aware URLs for different pages', () => {
  const musicPrompt = buildAgentPrompt({
    route: '/v2/examples/music-store',
    title: 'Music Store Example',
    origin: 'https://the-guild.dev',
    basePath: '/graphql/mesh',
  });
  assert.match(
    musicPrompt,
    /https:\/\/the-guild\.dev\/graphql\/mesh\/v2\/examples\/music-store\.md/,
  );
  assert.match(
    musicPrompt,
    /https:\/\/the-guild\.dev\/graphql\/mesh\/skills\/mesh-v2-directive-first\/SKILL\.md/,
  );
  assert.match(musicPrompt, /https:\/\/the-guild\.dev\/graphql\/mesh\/llms\.txt/);
  assert.doesNotMatch(musicPrompt, /\/graphql\/mesh\/graphql\/mesh/);

  const migrationPrompt = buildAgentPrompt({
    route: '/v2/guides/migration',
    title: 'Migration',
    origin: 'https://graphql-mesh.dev',
    basePath: '/',
  });
  assert.match(migrationPrompt, /https:\/\/graphql-mesh\.dev\/v2\/guides\/migration\.md/);
  assert.match(
    migrationPrompt,
    /https:\/\/graphql-mesh\.dev\/skills\/mesh-v2-migration\/SKILL\.md/,
  );
  assert.match(migrationPrompt, /https:\/\/graphql-mesh\.dev\/llms\.txt/);
});

test('generated public artifacts exist and link cleanly when present', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const llmsPath = path.resolve(__dirname, '../public/llms.txt');
  const musicTwin = path.resolve(__dirname, '../public/v2/examples/music-store.md');
  if (!fs.existsSync(llmsPath) || !fs.existsSync(musicTwin)) return;

  const llms = fs.readFileSync(llmsPath, 'utf8');
  assert.match(llms, /\/skills\/mesh-v2-directive-first\/SKILL\.md/);
  assert.match(llms, /\/skills\/mesh-v2-migration\/SKILL\.md/);
  assert.match(llms, /https:\/\/specs\.graphql-mesh\.dev\/llms\.txt/);
  assert.match(llms, /\/v2\/examples\/music-store\.md/);
  assert.match(llms, /\/v2\/guides\/migration\.md/);

  const twin = fs.readFileSync(musicTwin, 'utf8');
  assert.doesNotMatch(twin, /from ['"].*components\//);
  assert.match(twin, /https:\/\/specs\.graphql-mesh\.dev\/sql\/v0\.1#@sql/);
});
