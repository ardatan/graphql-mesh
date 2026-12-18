import type { Metadata } from 'next';
import { breadcrumbLd, JsonLd } from '../../components/json-ld';
import manifest from '../../generated/changelogs-manifest.json';

const description =
  'Dated GraphQL Mesh release notes from GitHub Releases (aggregate day buckets).';

export const metadata: Metadata = {
  // String title only — Nextra pageMap cannot render `{ absolute }` title objects.
  title: 'Changelogs',
  description,
  alternates: {
    canonical: '/changelogs',
  },
};

type ChangelogRow = (typeof manifest.entries)[number];

function formatDay(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export default function ChangelogsIndexPage() {
  const releases = [...(manifest.entries as ChangelogRow[])];

  return (
    <>
      <JsonLd
        data={[
          {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: 'GraphQL Mesh changelogs',
            description,
            url: `${process.env.SITE_URL || 'https://graphql-mesh.dev'}/changelogs`,
          },
          breadcrumbLd([
            { name: 'GraphQL Mesh', path: '/' },
            { name: 'Changelogs', path: '/changelogs' },
          ]),
        ]}
      />
      <main data-pagefind-ignore="all" className="mx-auto w-full max-w-3xl px-4 py-10 md:px-8">
        <h1 className="mb-2 text-3xl font-semibold tracking-tight text-green-1000 dark:text-white md:text-4xl">
          Changelogs
        </h1>
        <p className="mb-10 text-base text-neutral-600 dark:text-neutral-400">
          Dated release notes from GitHub Releases (changesets aggregates).
        </p>
        <ol className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {releases.map(entry => (
            <li
              key={entry.slug}
              className="flex flex-wrap items-baseline justify-between gap-2 py-3"
            >
              <a
                href={`/changelogs/${entry.slug}`}
                className="font-medium text-blue-700 underline-offset-2 hover:underline dark:text-blue-300"
              >
                {entry.title}
              </a>
              <span className="text-sm text-neutral-500 dark:text-neutral-400">
                {formatDay(entry.publishedAt)}
                {entry.packageCount > 0
                  ? ` · ${entry.packageCount}${entry.packageCountClipped ? '+' : ''} ${
                      entry.packageCount === 1 && !entry.packageCountClipped
                        ? 'package'
                        : 'packages'
                    }`
                  : ''}
              </span>
            </li>
          ))}
        </ol>
      </main>
    </>
  );
}
