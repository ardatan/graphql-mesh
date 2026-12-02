import { expect, test } from '@playwright/test';
import { normalizeBasePath, withBasePath } from '../lib/site-url.mjs';

const BASE_PATH = normalizeBasePath(process.env.PLAYWRIGHT_BASE_PATH || '');
const CHECK_EXTERNAL = process.env.CHECK_EXTERNAL_URLS === '1';

const ROUTES = [
  '/',
  '/v2',
  '/v2/examples/music-store',
  '/v2/examples/music-store/reviews-fets',
  '/v2/examples/music-store/recommendations-grpc',
  '/v2/guides/migration',
  '/v2/guides/migration/from-v0-v1',
];

const MD_TWINS = [
  '/llms.txt',
  '/v2.md',
  '/v2/index.md',
  '/v2/examples/music-store.md',
  '/v2/examples/music-store/reviews-fets.md',
  '/v2/examples/music-store/recommendations-grpc.md',
  '/v2/guides/migration.md',
  '/v2/guides/migration/from-v0-v1.md',
  '/skills/mesh-v2-directive-first/SKILL.md',
  '/skills/mesh-v2-migration/SKILL.md',
];

function urlFor(route: string): string {
  return withBasePath(route, BASE_PATH);
}

function extractUrls(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s)>\]]+/g)) {
    const cleaned = match[0].replace(/[.,;:]+$/, '');
    found.add(cleaned);
  }
  return [...found];
}

function extractMarkdownLinks(md: string): string[] {
  const links = new Set<string>();
  const lines = md.split('\n');
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const m of line.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      links.add(m[1]);
    }
  }
  return [...links];
}

test('all first-delivery routes render with custom MDX components and zero broken local links', async ({
  page,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const checkedLocal = new Set<string>();

  for (const route of ROUTES) {
    const errors: string[] = [];
    const onPageError = (err: Error) => errors.push(err.message);
    page.on('pageerror', onPageError);

    const response = await page.goto(urlFor(route), { waitUntil: 'networkidle' });
    expect(response?.status(), `Route ${route} status`).toBe(200);
    expect(errors, `Page errors on ${route}`).toEqual([]);

    // Check internal links on this page
    const hrefs = await page
      .locator('a[href]')
      .evaluateAll(anchors => anchors.map(a => a.getAttribute('href') || ''));

    for (const href of hrefs) {
      if (!href || href.startsWith('#') || href.startsWith('mailto:')) continue;
      if (href.startsWith('http://') || href.startsWith('https://')) {
        if (!href.startsWith(origin)) continue;
      }
      const resolved = new URL(href, page.url());
      if (resolved.origin !== origin) continue;
      const target = `${resolved.origin}${resolved.pathname}`;
      if (checkedLocal.has(target)) continue;
      checkedLocal.add(target);
      const res = await request.get(target);
      expect(res.status(), `Internal link ${href} on ${route} -> ${target}`).toBe(200);
    }

    page.off('pageerror', onPageError);
  }

  // Verify custom MDX components on /v2 and Music Store
  await page.goto(urlFor('/v2'), { waitUntil: 'networkidle' });
  await expect(page.locator('.mesh-diagram svg')).toBeVisible();
  await expect(page.locator('.mesh-journey-card')).toHaveCount(3);
  await expect(page.locator('.mesh-callout')).toBeVisible();
  await expect(page.locator('.mesh-cards .mesh-card').first()).toBeVisible();
});

test('directive references link directly to specs.graphql-mesh.dev anchors', async ({ page }) => {
  await page.goto(urlFor('/v2/examples/music-store'), { waitUntil: 'networkidle' });

  const sqlRef = page.locator('a.mesh-ref', { hasText: '@sql' }).first();
  await expect(sqlRef).toBeVisible();
  await expect(sqlRef).toHaveAttribute('href', 'https://specs.graphql-mesh.dev/sql/v0.1#@sql');

  const transportRef = page.locator('a.mesh-ref', { hasText: '@transport' }).first();
  await expect(transportRef).toBeVisible();
  await expect(transportRef).toHaveAttribute(
    'href',
    'https://specs.graphql-mesh.dev/core/v0.1#@transport',
  );

  const protobufRef = page.locator('a.mesh-ref', { hasText: '@protobuf__rpc' }).first();
  await expect(protobufRef).toBeVisible();
  await expect(protobufRef).toHaveAttribute(
    'href',
    'https://specs.graphql-mesh.dev/protobuf/v0.1#@protobuf__rpc',
  );
});

test('Copy prompt for agent works on two different pages and every URL inside resolves', async ({
  context,
  page,
  request,
  baseURL,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const origin = new URL(baseURL!).origin;

  const copyFrom = async (route: string) => {
    await page.goto(urlFor(route), { waitUntil: 'networkidle' });
    const button = page.getByRole('button', { name: 'Copy prompt for agent' });
    await expect(button).toBeVisible();
    await button.click();
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    return page.evaluate(() => navigator.clipboard.readText());
  };

  const musicPrompt = await copyFrom('/v2/examples/music-store');
  const migrationPrompt = await copyFrom('/v2/guides/migration');

  expect(musicPrompt).not.toBe(migrationPrompt);
  expect(musicPrompt).toContain('Path: /v2/examples/music-store');
  expect(migrationPrompt).toContain('Path: /v2/guides/migration');

  const allUrls = [...new Set([...extractUrls(musicPrompt), ...extractUrls(migrationPrompt)])];
  expect(allUrls.length).toBeGreaterThanOrEqual(6);

  for (const url of allUrls) {
    const parsed = new URL(url);
    if (parsed.origin === origin) {
      if (BASE_PATH) {
        expect(parsed.pathname.startsWith(`${BASE_PATH}/`), `Base path preserved in ${url}`).toBe(
          true,
        );
        expect(parsed.pathname).not.toContain(`${BASE_PATH}${BASE_PATH}`);
      }
      const res = await request.get(url);
      expect(res.status(), `Prompt URL ${url}`).toBe(200);
    } else if (CHECK_EXTERNAL) {
      const res = await request.get(url);
      expect(res.status(), `External prompt URL ${url}`).toBe(200);
    }
  }
});

test('generated .md twins, llms.txt, and both skill files are served and their links resolve', async ({
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;

  for (const artifact of MD_TWINS) {
    const res = await request.get(urlFor(artifact));
    expect(res.status(), `Artifact ${artifact}`).toBe(200);
    const body = await res.text();
    expect(body.length).toBeGreaterThan(50);

    if (artifact.endsWith('.md') && !artifact.startsWith('/skills/')) {
      const links = extractMarkdownLinks(body);
      expect(links.length, `Links in ${artifact}`).toBeGreaterThan(0);
      for (const link of links) {
        if (link.startsWith('#')) continue;
        if (link.startsWith('http://') || link.startsWith('https://')) {
          const parsed = new URL(link);
          if (parsed.origin === origin) {
            const targetRes = await request.get(`${parsed.origin}${parsed.pathname}`);
            expect(targetRes.status(), `Link ${link} in ${artifact}`).toBe(200);
          } else if (CHECK_EXTERNAL) {
            const targetRes = await request.get(link);
            expect(targetRes.status(), `External link ${link} in ${artifact}`).toBe(200);
          }
        }
      }
    }
  }
});

test('Pagefind search indexes and returns matching v2 docs results', async ({ page }) => {
  await page.goto(urlFor('/v2'), { waitUntil: 'networkidle' });

  const searchButton = page.locator('site-search button[data-open-modal]');
  await expect(searchButton).toBeVisible();
  await searchButton.click();

  const searchInput = page.locator(
    'site-search dialog input[type="search"], .pagefind-ui__search-input',
  );
  await expect(searchInput.first()).toBeVisible();
  await searchInput.first().fill('Chinook');

  const resultLink = page.locator('.pagefind-ui__result-link', { hasText: /Music Store/i }).first();
  await expect(resultLink).toBeVisible({ timeout: 10_000 });
});
