import { Anchor, Callout, type NextPageProps } from '@theguild/components';
import { generateStaticParamsFor, importPage } from '@theguild/components/pages';
import { V2CopyAgentPrompt } from '../../components/v2-copy-agent-prompt';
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
  '/v2/ai/agent-flow':
    'Given OpenAPI and/or SQL and/or gRPC/proto and/or .graphql inputs plus a field list, assemble one GraphQL Mesh supergraph with selective Hand-write SDL (or Generate + filter for large specs), and validate with mesh-compose.',
  '/v2/ai/agent-skills':
    'Install or follow the GraphQL Mesh selective-expose and migration skills for this project.',
  '/v2/ai/copy-prompt':
    'Use or extend page-scoped agent prompts (path, title, section skills/task) for GraphQL Mesh docs.',
  '/v2/ai':
    'Orient on GraphQL Mesh Agent & AI docs: skills, agent flow, copy prompt, and AI-assisted authoring.',
  '/v2/guides/migration':
    'Migrate this project to Mesh v2 using the migration skill; selective .graphql or Generate + filter as appropriate.',
  '/v2/paths/hand-write':
    'Author selective Mesh subgraph SDL for the described upstreams and compose it.',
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
