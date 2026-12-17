import type { FC } from 'react';

const siteUrl = process.env.SITE_URL || 'https://graphql-mesh.dev';

type JsonLdProps = {
  data: Record<string, unknown> | Record<string, unknown>[];
};

/** JSON for `<script type="application/ld+json">` — escape `<` so `</script` cannot break out. */
function jsonLdHtml(data: JsonLdProps['data']): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export const JsonLd: FC<JsonLdProps> = ({ data }) => (
  <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(data) }} />
);

export function softwareApplicationLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'GraphQL Mesh',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Any',
    url: siteUrl,
    description:
      'Federate any API into a GraphQL Supergraph. Build Federated GraphQL subgraphs, compose, and run with any Federation Gateway and Router.',
    author: {
      '@type': 'Person',
      name: 'Arda TANRIKULU',
      url: 'https://github.com/ardatan',
    },
    publisher: {
      '@type': 'Person',
      name: 'Arda TANRIKULU',
      url: 'https://github.com/ardatan',
    },
  };
}

export function breadcrumbLd(items: { name: string; path: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: `${siteUrl}${item.path === '/' ? '' : item.path}`,
    })),
  };
}

export function techArticleLd(opts: { title: string; description?: string; path: string }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: opts.title,
    description: opts.description,
    url: `${siteUrl}${opts.path}`,
    author: {
      '@type': 'Person',
      name: 'Arda TANRIKULU',
      url: 'https://github.com/ardatan',
    },
    publisher: {
      '@type': 'Person',
      name: 'Arda TANRIKULU',
      url: 'https://github.com/ardatan',
    },
  };
}
