import { Anchor, Callout, type NextPageProps } from '@theguild/components';
import { generateStaticParamsFor, importPage } from '@theguild/components/pages';
import {
  JsonLd,
  breadcrumbLd,
  techArticleLd,
} from '../../components/json-ld';
import { useMDXComponents } from '../../mdx-components';
import { Giscus } from '../giscus';
import { websiteName } from '../metadata';

export const generateStaticParams = generateStaticParamsFor('mdxPath');

const siteUrl = process.env.SITE_URL || 'https://graphql-mesh.dev';

function pageTitleText(title: unknown): string | undefined {
  if (typeof title === 'string') return title.trim();
  if (!title || typeof title !== 'object') return undefined;
  if ('absolute' in title && typeof title.absolute === 'string') return title.absolute.trim();
  if ('default' in title && typeof title.default === 'string') return title.default.trim();
  return undefined;
}

function docsVersionLabel(mdxPath: string[] | undefined): 'v0' | 'v1' | 'v2' | null {
  const root = mdxPath?.[0];
  if (root === 'docs') return 'v0';
  if (root === 'v1') return 'v1';
  if (root === 'v2') return 'v2';
  return null;
}

function pagePath(mdxPath: string[] | undefined): string {
  if (!mdxPath?.length) return '/';
  return `/${mdxPath.join('/')}`;
}

function hasMarkdownTwin(mdxPath: string[] | undefined): boolean {
  const root = mdxPath?.[0];
  return root === 'v2' || root === 'v1' || root === 'docs';
}

export async function generateMetadata(props: NextPageProps<'...mdxPath'>) {
  const params = await props.params;
  const { metadata } = await importPage(params.mdxPath);
  const version = docsVersionLabel(params.mdxPath);
  const path = pagePath(params.mdxPath);
  const baseTitle = pageTitleText(metadata?.title);
  const baseDescription =
    typeof metadata?.description === 'string' ? metadata.description : undefined;

  let title = metadata?.title;
  let description = baseDescription;

  // Disambiguate v0/v1/v2 in <title> and description (Uri SEO collision on OpenAPI etc.).
  // Use string titles only — `{ absolute }` objects break Nextra pageMap rendering.
  if (version === 'v0' || version === 'v1') {
    const label = version === 'v0' ? 'v0' : 'v1';
    const siteLabel = version === 'v0' ? 'GraphQL Mesh v0' : 'GraphQL Mesh v1';
    if (baseTitle && baseTitle !== websiteName) {
      title = `${baseTitle} (${label})`;
    } else if (baseTitle === websiteName) {
      title = siteLabel;
    }
    description = description
      ? `${siteLabel} documentation (superseded by v2). ${description}`
      : `${siteLabel} documentation (superseded by v2).`;
  } else if (version === 'v2') {
    if (baseTitle === websiteName || baseTitle === 'GraphQL Mesh v2 documentation') {
      title = 'v2 documentation';
    }
  }

  const nextMetadata: Record<string, unknown> = {
    ...metadata,
    title,
    ...(description ? { description } : {}),
  };

  if (hasMarkdownTwin(params.mdxPath)) {
    nextMetadata.alternates = {
      ...(typeof metadata?.alternates === 'object' && metadata.alternates
        ? metadata.alternates
        : {}),
      types: {
        'text/markdown': `${siteUrl}${path}.md`,
      },
    };
  }

  return nextMetadata;
}

const Wrapper = useMDXComponents().wrapper;

function LegacyDocsBanner({ version }: { version: 'v0' | 'v1' }) {
  return (
    <Callout type="warning">
      This is the documentation for the <b>old</b> GraphQL Mesh version {version}. We recommend
      upgrading to the latest GraphQL Mesh version v2.
      <br />
      <br />
      <Anchor href="/v2/guides/migration">Migrate to GraphQL Mesh v2</Anchor>
    </Callout>
  );
}

function legacyDocsVersion(mdxPath: string[] | undefined): 'v0' | 'v1' | null {
  const root = mdxPath?.[0];
  if (root === 'docs') return 'v0';
  if (root === 'v1') return 'v1';
  return null;
}

export default async function Page(props: NextPageProps<'...mdxPath'>) {
  const params = await props.params;
  const result = await importPage(params.mdxPath);
  const { default: MDXContent, toc, metadata } = result;
  const legacyVersion = legacyDocsVersion(params.mdxPath);
  const path = pagePath(params.mdxPath);
  const title = pageTitleText(metadata?.title) || websiteName;
  const description =
    typeof metadata?.description === 'string' ? metadata.description : undefined;
  const crumbs = [{ name: 'GraphQL Mesh', path: '/' }];
  if (params.mdxPath?.[0] === 'docs') {
    crumbs.push({ name: 'v0 docs', path: '/docs' });
  } else if (params.mdxPath?.[0] === 'v1') {
    crumbs.push({ name: 'v1 docs', path: '/v1' });
  } else if (params.mdxPath?.[0] === 'v2') {
    crumbs.push({ name: 'v2 docs', path: '/v2' });
  }
  if (params.mdxPath && params.mdxPath.length > 1) {
    crumbs.push({ name: title, path });
  }

  return (
    <Wrapper toc={toc} metadata={metadata} bottomContent={<Giscus />}>
      <JsonLd data={[techArticleLd({ title, description, path }), breadcrumbLd(crumbs)]} />
      {legacyVersion ? <LegacyDocsBanner version={legacyVersion} /> : null}
      <MDXContent {...props} params={params} />
    </Wrapper>
  );
}
