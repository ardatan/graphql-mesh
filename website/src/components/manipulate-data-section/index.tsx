import type { ReactNode } from 'react';
import Image from 'next/image';
import { Anchor, cn, DecorationIsolation, Heading } from '@theguild/components';
import manipulateSectionBlurBackground from './manipulate-section-blur-background.webp';

const termLinkClassName =
  'hive-focus rounded-sm text-white underline-offset-2 hover:underline focus-visible:underline';

export function ManipulateDataSection({ className }: { className?: string }) {
  return (
    <section
      className={cn(
        'relative rounded-3xl bg-green-1000 p-4 pt-6 sm:py-24 md:px-6 lg:px-12 2xl:px-24 md:pt-24 lg:py-[120px]',
        className,
      )}
    >
      <DecorationIsolation className="rounded-3xl">
        <Image
          src={manipulateSectionBlurBackground}
          alt=""
          className="absolute w-full h-full object-cover object-right"
        />
      </DecorationIsolation>
      <Heading as="h3" size="md" className="text-white text-center text-balance">
        From subgraph SDL to any Federation Gateway
      </Heading>
      <p className="mt-4 text-white/80 text-center text-balance">
        Same order as the docs: generate and optionally transform subgraphs, serve a subgraph peer
        when needed, compose, then serve the supergraph on the gateway you already run.
      </p>
      <dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4 lg:gap-6 mt-8 lg:mt-16 xl:[&>*:not(:first-child)]:pl-6 max-sm:[&>*:not(:first-child)]:pt-4 max-sm:divide-y xl:divide-x divide-green-700">
        <ListItem
          title="Generate"
          href="/v2/paths/generate"
          description={
            <>
              Emit Federation-ready Mesh subgraph SDL from{' '}
              <Anchor href="/v2/protocols/http-rest" className={termLinkClassName}>
                REST
              </Anchor>
              ,{' '}
              <Anchor href="/v2/protocols/http-rest" className={termLinkClassName}>
                SOAP
              </Anchor>
              ,{' '}
              <Anchor href="/v2/protocols/http-rest" className={termLinkClassName}>
                OData
              </Anchor>
              ,{' '}
              <Anchor href="/v2/protocols/protobuf" className={termLinkClassName}>
                gRPC
              </Anchor>
              ,{' '}
              <Anchor href="/v2/protocols/sql" className={termLinkClassName}>
                SQL
              </Anchor>
              , and more.
            </>
          }
        />
        <ListItem
          title="Transform"
          href="/v2/transforms"
          description={
            <>
              Optional reshape:{' '}
              <Anchor href="/v2/transforms/automatic" className={termLinkClassName}>
                Automatic Compose transforms
              </Anchor>{' '}
              or{' '}
              <Anchor href="/v2/transforms/by-hand" className={termLinkClassName}>
                Manual edit
              </Anchor>{' '}
              of the{' '}
              <Anchor href="/v2/paths/hand-write" className={termLinkClassName}>
                .graphql
              </Anchor>
              .
            </>
          }
        />
        <ListItem
          title="Serve Subgraph"
          href="/v2/serve-subgraph"
          description={
            <>
              When a foreign gateway needs a Mesh-backed Federation URL:{' '}
              <Anchor href="/v2/serve-subgraph" className={termLinkClassName}>
                Hive subgraph
              </Anchor>{' '}
              or{' '}
              <Anchor href="/v2/guides/build-subgraph-schema" className={termLinkClassName}>
                buildSubgraphSchema
              </Anchor>
              .
            </>
          }
        />
        <ListItem
          title="Compose"
          href="/v2/compose"
          description={
            <>
              <Anchor href="/v2/compose" className={termLinkClassName}>
                Mesh Compose
              </Anchor>{' '}
              (or your{' '}
              <Anchor href="/v2/registry" className={termLinkClassName}>
                registry
              </Anchor>
              ) turns subgraphs into a supergraph.
            </>
          }
        />
        <ListItem
          title="Serve Supergraph"
          href="/v2/serve"
          description={
            <>
              Run with any Federation Gateway:{' '}
              <Anchor href="/v2/serve/hive-gateway" className={termLinkClassName}>
                Hive Gateway
              </Anchor>
              ,{' '}
              <Anchor href="/v2/serve/apollo-router" className={termLinkClassName}>
                Apollo Router
              </Anchor>
              , and peers.
            </>
          }
        />
      </dl>
    </section>
  );
}

interface ListItemProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  description: ReactNode;
  href: string;
}
function ListItem({ title, description, href, ...rest }: ListItemProps) {
  return (
    <div {...rest}>
      <dt className="text-white font-medium">
        <Anchor href={href} className="hive-focus rounded-sm underline-offset-4 hover:underline">
          {title}
        </Anchor>
      </dt>
      <dd className="text-white/80 block mt-2">{description}</dd>
    </div>
  );
}
