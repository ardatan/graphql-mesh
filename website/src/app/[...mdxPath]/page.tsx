import { Anchor, Callout, type NextPageProps } from '@theguild/components';
import { generateStaticParamsFor, importPage } from '@theguild/components/pages';
import { useMDXComponents } from '../../mdx-components';
import { Giscus } from '../giscus';
import { websiteName } from '../metadata';

export const generateStaticParams = generateStaticParamsFor('mdxPath');

function pageTitleText(title: unknown): string | undefined {
  if (typeof title === 'string') return title.trim();
  if (!title || typeof title !== 'object') return undefined;
  if ('absolute' in title && typeof title.absolute === 'string') return title.absolute.trim();
  if ('default' in title && typeof title.default === 'string') return title.default.trim();
  return undefined;
}

export async function generateMetadata(props: NextPageProps<'...mdxPath'>) {
  const params = await props.params;
  const { metadata } = await importPage(params.mdxPath);
  // The site template is "%s | GraphQL Mesh". Skip it when the page title is already the site name.
  if (pageTitleText(metadata?.title) === websiteName) {
    return { ...metadata, title: { absolute: websiteName } };
  }
  return metadata;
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

  return (
    <Wrapper toc={toc} metadata={metadata} bottomContent={<Giscus />}>
      {legacyVersion ? <LegacyDocsBanner version={legacyVersion} /> : null}
      <MDXContent {...props} params={params} />
    </Wrapper>
  );
}
