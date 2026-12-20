import { ExamplesSandbox } from '../../../components/examples-sandbox';
import { breadcrumbLd, JsonLd } from '../../../components/json-ld';

export const metadata = {
  title: 'Live examples',
  description:
    'Interactive GraphQL Mesh examples in the browser: OpenAPI, JSON Schema, gRPC, SQL, and more — open any sandbox and explore the generated GraphQL API.',
};

export default function ExamplesPage() {
  return (
    <div className="flex min-h-[calc(100vh-var(--nextra-navbar-height))] flex-col">
      <JsonLd
        data={breadcrumbLd([
          { name: 'GraphQL Mesh', path: '/' },
          { name: 'Examples', path: '/examples' },
        ])}
      />
      <h1 className="sr-only">GraphQL Mesh live examples</h1>
      <ExamplesSandbox />
    </div>
  );
}
