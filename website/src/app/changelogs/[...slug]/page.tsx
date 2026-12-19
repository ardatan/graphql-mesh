import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { marked } from 'marked';
import { filterReleaseMarkdownForSite } from '../../../../scripts/collect-changelogs.mjs';
import { breadcrumbLd, JsonLd, techArticleLd } from '../../../components/json-ld';
import manifest from '../../../generated/changelogs-manifest.json';
import { sanitizeChangelogHtml } from '../sanitize-changelog-html.mjs';
import './changelog.css';

type ChangelogRow = (typeof manifest.entries)[number];

function entryForSlug(slugParts: string[]): ChangelogRow | undefined {
  const slug = slugParts.join('/');
  return manifest.entries.find(entry => entry.slug === slug);
}

export function generateStaticParams() {
  // `output: 'export'` rejects an empty dynamic-params list; keep a placeholder
  // when there are no dated Releases yet (renders via notFound below).
  if (manifest.entries.length === 0) return [{ slug: ['__none__'] }];
  return manifest.entries.map(entry => ({
    slug: entry.slug.split('/'),
  }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  if (!entry) return {};
  const description = `GraphQL Mesh release notes for ${entry.title}.`;
  return {
    // String title only — Nextra pageMap cannot render `{ absolute }` title objects.
    title: `${entry.title} · Changelogs`,
    description,
    alternates: {
      canonical: `/changelogs/${entry.slug}`,
    },
  };
}

export default async function ChangelogPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  // Old per-package paths are redirected in next.config.js; unknown slugs 404.
  if (!entry) notFound();

  const raw = readFileSync(join(process.cwd(), entry.bodyPath), 'utf8');
  const body = filterReleaseMarkdownForSite(raw);
  if (!body) notFound();
  const html = sanitizeChangelogHtml(await marked.parse(body, { gfm: true, breaks: false }));
  const path = `/changelogs/${entry.slug}`;
  const description = `GraphQL Mesh release notes for ${entry.title}.`;

  return (
    <>
      <JsonLd
        data={[
          techArticleLd({ title: entry.title, description, path }),
          breadcrumbLd([
            { name: 'GraphQL Mesh', path: '/' },
            { name: 'Changelogs', path: '/changelogs' },
            { name: entry.title, path },
          ]),
        ]}
      />
      <article
        data-pagefind-ignore="all"
        className="changelog-page mx-auto w-full max-w-3xl px-4 py-10 md:px-8"
      >
        <p className="mb-3 text-sm text-neutral-500 dark:text-neutral-400">
          <a
            href="/changelogs"
            className="font-medium text-blue-700 underline underline-offset-2 hover:no-underline dark:text-blue-300"
          >
            All releases
          </a>
          {' · '}
          <a
            href={entry.htmlUrl}
            className="font-medium text-blue-700 underline underline-offset-2 hover:no-underline dark:text-blue-300"
          >
            GitHub Release
          </a>
        </p>
        <h1 className="mb-2 text-3xl font-semibold tracking-tight text-green-1000 dark:text-white md:text-4xl">
          {entry.title}
        </h1>
        <p className="mb-10 text-base text-neutral-600 dark:text-neutral-400">
          Aggregate release notes from GitHub Releases (changesets).
        </p>
        <div className="changelog-body" dangerouslySetInnerHTML={{ __html: html }} />
      </article>
    </>
  );
}
