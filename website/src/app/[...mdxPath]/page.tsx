import { Anchor, Callout, type NextPageProps } from '@theguild/components';
import { generateStaticParamsFor, importPage } from '@theguild/components/pages';
import { V2CopyAgentPrompt } from '../../components/v2-copy-agent-prompt';
import { useMDXComponents } from '../../mdx-components';
import { Giscus } from '../giscus';

export const generateStaticParams = generateStaticParamsFor('mdxPath');

export async function generateMetadata(props: NextPageProps<'...mdxPath'>) {
  const params = await props.params;
  const { metadata } = await importPage(params.mdxPath);
  return metadata;
}

const Wrapper = useMDXComponents().wrapper;

function LegacyDocsBanner() {
  return (
    <Callout type="warning">
      This is the documentation for the <b>old</b> GraphQL Mesh version v0. We recommend upgrading
      to the latest GraphQL Mesh version v1.
      <br />
      <br />
      <Anchor href="/v1/migration-from-v0">Migrate to GraphQL Mesh v1</Anchor>
    </Callout>
  );
}

function v2RouteFromMdxPath(mdxPath: string[] | undefined): string | null {
  if (!mdxPath?.length || mdxPath[0] !== 'v2') return null;
  if (mdxPath.length === 1) return '/v2';
  return `/${mdxPath.join('/')}`;
}

const AGENT_TASK_HINTS: Record<string, string> = {
  '/v2/guides/agent-flow':
    'Given the attached OpenAPI/Swagger and .graphql files, connect only the named fields into one Mesh v2 supergraph using directive-first SDL.',
  '/v2/guides/agent-skills':
    'Install or follow the Mesh v2 directive-first and migration skills for this project.',
  '/v2/guides/migration':
    'Migrate this project to Mesh v2 directive-first SDL using the migration skill.',
  '/v2/paths/hand-write':
    'Author selective Mesh subgraph SDL (directive-first) for the described upstreams and compose it.',
};

export default async function Page(props: NextPageProps<'...mdxPath'>) {
  const params = await props.params;
  const result = await importPage(params.mdxPath);
  const { default: MDXContent, toc, metadata } = result;
  const isLegacyDocs = params.mdxPath?.[0] === 'docs';
  const v2Route = v2RouteFromMdxPath(params.mdxPath);
  const title =
    typeof metadata?.title === 'string'
      ? metadata.title
      : typeof metadata?.title === 'object' &&
          metadata.title &&
          'absolute' in metadata.title &&
          typeof metadata.title.absolute === 'string'
        ? metadata.title.absolute
        : undefined;

  return (
    <Wrapper toc={toc} metadata={metadata} bottomContent={<Giscus />}>
      {isLegacyDocs ? <LegacyDocsBanner /> : null}
      {v2Route ? (
        <V2CopyAgentPrompt route={v2Route} title={title} taskHint={AGENT_TASK_HINTS[v2Route]} />
      ) : null}
      <MDXContent {...props} params={params} />
    </Wrapper>
  );
}
