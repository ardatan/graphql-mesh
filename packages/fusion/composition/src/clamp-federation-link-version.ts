import type { ConstArgumentNode, ConstDirectiveNode, DocumentNode } from 'graphql';
import { Kind, parse, visit } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { composeServices } from '@theguild/federation-composition';

const FEDERATION_LINK_PREFIX = 'https://specs.apollo.dev/federation/';
const FEDERATION_LINK_URL_REGEX = /^https:\/\/specs\.apollo\.dev\/federation\/v(\d+)\.(\d+)$/;
const UNKNOWN_FEDERATION_LINK_VERSION = 'UNKNOWN_FEDERATION_LINK_VERSION';
const MAX_PROBED_MINOR = 99;

interface FederationVersion {
  major: number;
  minor: number;
}

/**
 * Highest federation `@link` spec version Mesh Compose accepts. Guild 0.30
 * accepts Federation links up to v2.14, which matches this ceiling. Versions
 * above Guild's probed maximum, up to this ceiling, are downgraded to Guild's
 * maximum. Anything above is left untouched so composition fails with its usual
 * "Invalid version" error.
 */
export const MAX_ACCEPTED_FEDERATION_LINK_VERSION: FederationVersion = { major: 2, minor: 14 };

let cachedMaxSupportedVersion: FederationVersion | undefined;

function isFederationVersionSupported(version: FederationVersion): boolean {
  const result = composeServices([
    {
      name: 'probe',
      typeDefs: parse(/* GraphQL */ `
        extend schema @link(url: "${FEDERATION_LINK_PREFIX}v${version.major}.${version.minor}")
        type Query {
          probe: String
        }
      `),
    },
  ]);
  return !result.errors?.some(error => error.extensions?.code === UNKNOWN_FEDERATION_LINK_VERSION);
}

/**
 * `@theguild/federation-composition` does not export its supported federation
 * spec versions, so the highest `federation/v2.X` it accepts is found by probing
 * the library itself. This keeps the clamp in sync with the installed version.
 */
export function getMaxSupportedFederationVersion(): FederationVersion {
  if (cachedMaxSupportedVersion) {
    return cachedMaxSupportedVersion;
  }
  let minor = 0;
  while (minor < MAX_PROBED_MINOR && isFederationVersionSupported({ major: 2, minor: minor + 1 })) {
    minor++;
  }
  cachedMaxSupportedVersion = { major: 2, minor };
  return cachedMaxSupportedVersion;
}

function parseFederationLinkVersion(url: string): FederationVersion | undefined {
  const match = FEDERATION_LINK_URL_REGEX.exec(url);
  if (!match) {
    return undefined;
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

function isHigherVersion(a: FederationVersion, b: FederationVersion): boolean {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

function clampLinkDirective(
  directive: ConstDirectiveNode,
  max: FederationVersion,
): ConstDirectiveNode {
  if (directive.name.value !== 'link') {
    return directive;
  }
  const urlArg = directive.arguments?.find(arg => arg.name.value === 'url');
  if (urlArg?.value.kind !== Kind.STRING) {
    return directive;
  }
  const version = parseFederationLinkVersion(urlArg.value.value);
  if (
    !version ||
    !isHigherVersion(version, max) ||
    isHigherVersion(version, MAX_ACCEPTED_FEDERATION_LINK_VERSION)
  ) {
    return directive;
  }
  const url = `${FEDERATION_LINK_PREFIX}v${max.major}.${max.minor}`;
  const clampedUrlArg: ConstArgumentNode = {
    ...urlArg,
    value: { kind: Kind.STRING, value: url },
  };
  return {
    ...directive,
    arguments: directive.arguments?.map(arg => (arg === urlArg ? clampedUrlArg : arg)),
  };
}

/**
 * Guild composition rejects federation `@link` versions it does not know
 * (`UNKNOWN_FEDERATION_LINK_VERSION`). Guild 0.30 accepts links up to v2.14.
 * Downgrades schema definition/extension `@link(url: ".../federation/vX.Y")`
 * above Guild's highest supported version, up to and including
 * {@link MAX_ACCEPTED_FEDERATION_LINK_VERSION}. Versions at or below Guild's
 * maximum, versions above the ceiling, `import` and other link arguments are
 * left untouched. `@cacheTag` and Connectors are stripped before this clamp and
 * restored after composition.
 *
 * Only for subgraph SDL going into Guild composition, never the supergraph.
 */
export function clampFederationLinkVersion(typeDefs: DocumentNode): DocumentNode {
  const max = getMaxSupportedFederationVersion();
  let changed = false;
  const clampDirectives = (directives: readonly ConstDirectiveNode[] | undefined) => {
    if (!directives) {
      return directives;
    }
    let nodeChanged = false;
    const next = directives.map(directive => {
      const clamped = clampLinkDirective(directive, max);
      if (clamped !== directive) {
        nodeChanged = true;
      }
      return clamped;
    });
    if (nodeChanged) {
      changed = true;
      return next;
    }
    return directives;
  };
  const result = visit(typeDefs, {
    SchemaDefinition(node) {
      const directives = clampDirectives(node.directives);
      return directives === node.directives ? undefined : { ...node, directives };
    },
    SchemaExtension(node) {
      const directives = clampDirectives(node.directives);
      return directives === node.directives ? undefined : { ...node, directives };
    },
  });
  return changed ? result : typeDefs;
}

export function clampFederationLinkVersions(subgraphs: ServiceDefinition[]): ServiceDefinition[] {
  return subgraphs.map(subgraph => {
    const clamped = clampFederationLinkVersion(subgraph.typeDefs);
    return clamped === subgraph.typeDefs ? subgraph : { ...subgraph, typeDefs: clamped };
  });
}
