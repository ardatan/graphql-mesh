import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { marked } from 'marked';
import {
  filterReleaseMarkdownForSite,
  packageForChangelogSlug,
  packageReleaseMarkdownForSite,
} from '../../../../scripts/collect-changelogs.mjs';
import { breadcrumbLd, JsonLd, techArticleLd } from '../../../components/json-ld';
import manifest from '../../../generated/changelogs-manifest.json';
import { sanitizeChangelogHtml } from '../sanitize-changelog-html.mjs';
import './changelog.css';

type ChangelogRow = (typeof manifest.entries)[number];
type PackageRow = {
  name: string;
  slug: string;
  aliases?: string[];
  releaseSlugs: string[];
};

const packageRows: PackageRow[] = Array.isArray((manifest as { packages?: PackageRow[] }).packages)
  ? ((manifest as { packages?: PackageRow[] }).packages ?? [])
  : [];

function entryForSlug(slugParts: string[]): ChangelogRow | undefined {
  const slug = slugParts.join('/');
  return manifest.entries.find(entry => entry.slug === slug);
}

function packageForSlug(slugParts: string[]): PackageRow | undefined {
  return packageForChangelogSlug(packageRows, slugParts.join('/')) as PackageRow | undefined;
}

export function generateStaticParams() {
  // `output: 'export'` rejects an empty dynamic-params list; keep a placeholder
  // when there are no dated Releases yet (renders via notFound below).
  const params: { slug: string[] }[] = [];
  for (const entry of manifest.entries) {
    params.push({ slug: entry.slug.split('/') });
  }
  for (const pkg of packageRows) {
    params.push({ slug: pkg.slug.split('/') });
    for (const alias of pkg.aliases ?? []) {
      params.push({ slug: alias.split('/') });
    }
  }
  if (params.length === 0) return [{ slug: ['__none__'] }];
  return params;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  if (entry) {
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
  const pkg = packageForSlug(slug);
  if (!pkg) return {};
  const description = `GraphQL Mesh changelog entries for ${pkg.name}.`;
  return {
    title: `${pkg.name} · Changelogs`,
    description,
    alternates: {
      canonical: `/changelogs/${pkg.slug}`,
    },
  };
}

async function renderMarkdown(markdown: string) {
  return sanitizeChangelogHtml(await marked.parse(markdown, { gfm: true, breaks: false }));
}

export default async function ChangelogPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const entry = entryForSlug(slug);
  if (entry) {
    const raw = readFileSync(join(process.cwd(), entry.bodyPath), 'utf8');
    const body = filterReleaseMarkdownForSite(raw);
    if (!body) notFound();
    const html = await renderMarkdown(body);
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

  const pkg = packageForSlug(slug);
  // Unknown slugs 404. Colliding short names are not registered.
  if (!pkg) notFound();

  const releases = [];
  for (const releaseSlug of pkg.releaseSlugs) {
    const release = manifest.entries.find(row => row.slug === releaseSlug);
    if (!release) continue;
    const raw = readFileSync(join(process.cwd(), release.bodyPath), 'utf8');
    const markdown = packageReleaseMarkdownForSite(raw, pkg.name);
    if (!markdown) continue;
    releases.push({
      release,
      html: await renderMarkdown(markdown),
    });
  }

  const path = `/changelogs/${pkg.slug}`;
  const description = `GraphQL Mesh changelog entries for ${pkg.name}.`;

  return (
    <>
      <JsonLd
        data={[
          techArticleLd({ title: pkg.name, description, path }),
          breadcrumbLd([
            { name: 'GraphQL Mesh', path: '/' },
            { name: 'Changelogs', path: '/changelogs' },
            { name: pkg.name, path },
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
        </p>
        <h1 className="mb-2 text-3xl font-semibold tracking-tight text-green-1000 dark:text-white md:text-4xl">
          {pkg.name}
        </h1>
        <p className="mb-10 text-base text-neutral-600 dark:text-neutral-400">
          Releases for this package.
        </p>
        {releases.length === 0 ? (
          <p className="text-base text-neutral-600 dark:text-neutral-400">
            No changelog entries for this package.
          </p>
        ) : (
          <div className="space-y-10">
            {releases.map(({ release, html }) => (
              <section key={release.slug}>
                <h2 className="mb-4 text-xl font-semibold tracking-tight text-green-1000 dark:text-white">
                  <a
                    href={`/changelogs/${release.slug}`}
                    className="text-blue-700 underline-offset-2 hover:underline dark:text-blue-300"
                  >
                    {release.title}
                  </a>
                </h2>
                <div className="changelog-body" dangerouslySetInnerHTML={{ __html: html }} />
              </section>
            ))}
          </div>
        )}
      </article>
    </>
  );
}
