import { FrequentlyAskedQuestions } from '@theguild/components';
import { IndexPage } from '../../components/index-page';
import { rootMetadata } from '../metadata';
import MeshFAQ from './faq.mdx';

export const metadata = {
  title: {
    absolute: 'GraphQL Mesh',
  },
  description:
    'Federate any API into a GraphQL Supergraph. Build Federated GraphQL subgraphs, compose, and run with any Federation Gateway and Router.',
  alternates: {
    canonical: '.',
  },
  openGraph: {
    ...rootMetadata.openGraph,
    url: '.',
  },
};

export default function HomePage() {
  return (
    <IndexPage
      faq={
        <FrequentlyAskedQuestions className="mx-4 mt-6 md:mx-6" faqPages={['/']}>
          <MeshFAQ />
        </FrequentlyAskedQuestions>
      }
    />
  );
}
