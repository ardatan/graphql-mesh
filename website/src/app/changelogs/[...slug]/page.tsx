import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { marked } from 'marked';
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
  const description = `Changelog for ${entry.name}: every release with its changes and the pull requests behind them.`;
  return {
    // String title only — Nextra pageMap cannot render `{ absolute }` title objects.
    title: `${entry.name} changelog`,
    description,
    alternates: {
      canonical: `/changelogs/${entry.slug}`,
    },
  };
}

export default async function ChangelogPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  if (!entry) notFound();

  const raw = readFileSync(join(process.cwd(), entry.bodyPath), 'utf8');
  const body = raw.trim() || 'No GitHub Releases found for this package yet.';
  const html = sanitizeChangelogHtml(await marked.parse(body, { gfm: true, breaks: false }));
  const path = `/changelogs/${entry.slug}`;
  const description = `Changelog for ${entry.name}: every release with its changes and the pull requests behind them.`;
  const releasesUrl = `https://github.com/ardatan/graphql-mesh/releases?q=${encodeURIComponent(entry.name)}`;

  return (
    <>
      <JsonLd
        data={[
          techArticleLd({ title: `${entry.name} changelog`, description, path }),
          breadcrumbLd([
            { name: 'GraphQL Mesh', path: '/' },
            { name: 'Changelogs', path: '/changelogs' },

            { name: entry.name, path },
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
            All package changelogs
          </a>
          {' · '}
          <a
            href={releasesUrl}
            className="font-medium text-blue-700 underline underline-offset-2 hover:no-underline dark:text-blue-300"
          >
            GitHub Releases for {entry.name}
          </a>
        </p>
        <h1 className="mb-2 text-3xl font-semibold tracking-tight text-green-1000 dark:text-white md:text-4xl">
          {entry.name}
        </h1>
        <p className="mb-10 text-base text-neutral-600 dark:text-neutral-400">
          Release notes from GitHub Releases (changesets), assembled for this package.
        </p>
        <div className="changelog-body" dangerouslySetInnerHTML={{ __html: html }} />
      </article>
    </>
  );
}
