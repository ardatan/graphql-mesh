import type { Metadata } from 'next';
import { breadcrumbLd, JsonLd } from '../../components/json-ld';
import manifest from '../../generated/changelogs-manifest.json';

const description =
  'Package changelogs for GraphQL Mesh and related packages, from GitHub Releases.';

export const metadata: Metadata = {
  // String title only — Nextra pageMap cannot render `{ absolute }` title objects.
  title: 'Changelogs',
  description,
  alternates: {
    canonical: '/changelogs',
  },
};

type ChangelogRow = (typeof manifest.entries)[number];

function packagesWithReleases(entries: ChangelogRow[]) {
  return [...entries]
    .filter(entry => entry.releaseCount > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export default function ChangelogsIndexPage() {
  const packages = packagesWithReleases(manifest.entries);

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
          Release notes from GitHub Releases (changesets), one page per published package.
        </p>
        <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {packages.map(entry => (
            <li
              key={entry.slug}
              className="flex flex-wrap items-baseline justify-between gap-2 py-3"
            >
              <a
                href={`/changelogs/${entry.slug}`}
                className="font-medium text-blue-700 underline-offset-2 hover:underline dark:text-blue-300"
              >
                {entry.name}
              </a>
              <span className="text-sm text-neutral-500 dark:text-neutral-400">
                {entry.releaseCount} {entry.releaseCount === 1 ? 'release' : 'releases'}
              </span>
            </li>
          ))}
        </ul>
      </main>
    </>
  );
}
