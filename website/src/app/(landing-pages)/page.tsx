import { FrequentlyAskedQuestions } from '@theguild/components';
import { IndexPage } from '../../components/index-page';
import { breadcrumbLd, JsonLd } from '../../components/json-ld';
import { rootMetadata } from '../metadata';
import MeshFAQ from './faq.mdx';

export const metadata = {
  // Absolute so the inherited `%s | GraphQL Mesh` template does not become
  // "GraphQL Mesh | GraphQL Mesh". Index is display:hidden in app/_meta.
  title: {
    absolute: 'GraphQL Mesh',
  },
  description:
    'Federate any API into a GraphQL Supergraph. Build Federated GraphQL subgraphs, compose, and run with any Federation Gateway and Router.',
  alternates: {
    canonical: '.',
    // No homepage Markdown twin yet; do not advertise llms.txt (docs index) as page content.
  },
  openGraph: {
    ...rootMetadata.openGraph,
    url: '.',
  },
};

export default function HomePage() {
  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: 'GraphQL Mesh', path: '/' }])} />
      <IndexPage
        faq={
          <FrequentlyAskedQuestions className="mx-4 mt-6 md:mx-6" faqPages={['/']}>
            <MeshFAQ />
          </FrequentlyAskedQuestions>
        }
      />
    </>
  );
}
