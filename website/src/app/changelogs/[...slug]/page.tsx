import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { marked } from 'marked';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { breadcrumbLd, JsonLd, techArticleLd } from '../../../components/json-ld';
import { changelogBody } from '../../../../scripts/collect-changelogs.mjs';
import manifest from '../../../generated/changelogs-manifest.json';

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

export default async function ChangelogPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  if (!entry) notFound();

  const raw = readFileSync(join(process.cwd(), entry.changelogPath), 'utf8');
  const body = changelogBody(raw) || 'No published releases yet.';
  const html = await marked.parse(body, { gfm: true, breaks: false });
  const path = `/changelogs/${entry.slug}`;
  const description = `Changelog for ${entry.name}: every release with its changes and the pull requests behind them.`;
  const githubUrl = `https://github.com/ardatan/graphql-mesh/blob/master/packages/${entry.slug}/CHANGELOG.md`;

  return (
    <>
      <JsonLd
        data={[
          techArticleLd({ title: `${entry.name} changelog`, description, path }),
          breadcrumbLd([
            { name: 'GraphQL Mesh', path: '/' },
            { name: 'Changelogs', path: '/changelogs/compose-cli' },
            { name: entry.name, path },
          ]),
        ]}
      />
      <article
        data-pagefind-ignore="all"
        className="mx-auto w-full max-w-3xl px-4 py-10 md:px-6"
      >
        <p className="mb-4 text-sm text-neutral-500 dark:text-neutral-400">
          <a href={githubUrl} className="underline hover:no-underline">
            View CHANGELOG.md on GitHub
          </a>
        </p>
        <h1 className="mb-8 text-3xl font-medium text-green-1000 dark:text-white">{entry.name}</h1>
        <div
          className="prose dark:prose-invert max-w-none"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </article>
    </>
  );
}
