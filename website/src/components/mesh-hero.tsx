import {
  CallToAction,
  CheckIcon,
  cn,
  DecorationIsolation,
  GitHubIcon,
  Heading,
} from '@theguild/components';
import { HeroContainer, HeroFeatures, HeroLinks, type HeroContainerProps } from './hero';
import { MeshLogoIcon } from './mesh-logo';

export function MeshHero(props: HeroContainerProps) {
  return (
    <HeroContainer {...props} className={cn('mx-4 max-sm:mt-2 md:mx-6', props.className)}>
      <MeshDecorations />
      <MeshLogoStylized />
      <Heading as="h1" size="xl" className="mx-auto max-w-3xl text-balance text-center">
        GraphQL Mesh
      </Heading>
      <p className="mx-auto w-[512px] max-w-[80%] text-balance text-center leading-6 text-green-800">
        Federate any API into a GraphQL Supergraph
      </p>
      <HeroFeatures>
        <li>
          <CheckIcon className="text-green-800 shrink-0" />
          Build Federated GraphQL subgraphs from any API (REST, SOAP, OData, gRPC, SQL, and more)
        </li>
        <li>
          <CheckIcon className="text-green-800 shrink-0" />
          Support any GraphQL Platform incl. Hive and Apollo GraphOS
        </li>
        <li>
          <CheckIcon className="text-green-800 shrink-0" />
          Runs with any Federation Gateway and Router
        </li>
      </HeroFeatures>
      <HeroLinks>
        <CallToAction variant="primary-inverted" href="/v2">
          Documentation
        </CallToAction>
        <CallToAction
          variant="secondary"
          target="_blank"
          href="https://github.com/ardatan/graphql-mesh"
        >
          <GitHubIcon className="size-6" />
          GitHub
        </CallToAction>
      </HeroLinks>
    </HeroContainer>
  );
}

function MeshDecorations() {
  return (
    <DecorationIsolation className="-z-10">
      <MeshLogoIcon
        variant="dark"
        decorative
        className="pointer-events-none absolute left-[-200px] top-[calc(50%-200px)] size-[400px] select-none opacity-15"
      />
      <MeshLogoIcon
        variant="dark"
        decorative
        className="pointer-events-none absolute bottom-[-327px] right-[-316px] size-[640px] select-none opacity-15 max-md:hidden"
      />
    </DecorationIsolation>
  );
}

function MeshLogoStylized() {
  return (
    <div className="flex size-24 items-center justify-center rounded-3xl border border-white/80 bg-white/90 shadow-lg backdrop-blur-sm dark:border-white/20 dark:bg-[#042B29]">
      <MeshLogoIcon decorative className="size-16" />
    </div>
  );
}
