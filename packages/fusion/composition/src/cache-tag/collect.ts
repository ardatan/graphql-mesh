import type { ConstDirectiveNode, DocumentNode, GraphQLError } from 'graphql';
import { Kind, parse, visit } from 'graphql';
import { isMeshSpecLinkUrl, parseMeshSpecUrl } from '@graphql-mesh/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import {
  getMaxSupportedFederationVersion,
  MAX_ACCEPTED_FEDERATION_LINK_VERSION,
} from '../clamp-federation-link-version.js';
import {
  CACHE_TAG_MIN_FEDERATION_VERSION,
  cacheTagError,
  FEDERATION_LINK_URL_REGEX,
  findImportedLocalName,
  getStringArg,
  isAtLeastVersion,
  isHigherVersion,
  parseFederationLinkVersion,
  type CollectedSubgraphCacheTags,
} from './format.js';
import { validateSubgraphCacheTags } from './validate.js';

/**
 * Collect and validate Federation v2.12+ `@cacheTag` directives before running
 * Guild composition (which currently supports up to Federation v2.9).
 *
 * Subgraphs linking `federation/v2.12` through `MAX_ACCEPTED_FEDERATION_LINK_VERSION`
 * have `@cacheTag` validated, recorded per subgraph, and stripped from the copy
 * handed to Guild so `clampFederationLinkVersions` can downgrade the link to Guild's
 * maximum without failing on the unknown `@cacheTag` import. Subgraphs below v2.12
 * or above the Mesh ceiling are left untouched so Guild reports its usual errors.
 *
 * Also rejects `@cacheTag` imported from Mesh `cache/v0.1` or `core/v0.1` links so
 * `@cacheTag` stays strictly in Federation v2.12+.
 */
export function collectCacheTagsBeforeGuild(annotatedSubgraphs: ServiceDefinition[]): {
  subgraphs: ServiceDefinition[];
  collectedBySubgraph: Map<string, CollectedSubgraphCacheTags>;
  errors: GraphQLError[];
} {
  const errors: GraphQLError[] = [];
  const collectedBySubgraph = new Map<string, CollectedSubgraphCacheTags>();
  const guildMax = getMaxSupportedFederationVersion();
  const guildSupportsV212 = isAtLeastVersion(guildMax, CACHE_TAG_MIN_FEDERATION_VERSION);

  const subgraphs = annotatedSubgraphs.map(subgraph => {
    const doc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    // Reject @cacheTag mistakenly imported from Mesh cache/v0.1 or core/v0.1.
    for (const def of doc.definitions) {
      if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
        continue;
      }
      for (const dir of def.directives || []) {
        if (dir.name.value !== 'link') {
          continue;
        }
        const url = getStringArg(dir, 'url');
        if (!url || !isMeshSpecLinkUrl(url)) {
          continue;
        }
        const parsedMesh = parseMeshSpecUrl(url);
        if (!parsedMesh || (parsedMesh.name !== 'cache' && parsedMesh.name !== 'core')) {
          continue;
        }
        if (findImportedLocalName(dir, '@cacheTag') != null) {
          errors.push(
            cacheTagError(
              subgraph.name,
              `@cacheTag is a Federation v2.12 directive and must be imported from https://specs.apollo.dev/federation/v2.12 (or later), not ${url}`,
            ),
          );
        }
      }
    }

    if (guildSupportsV212) {
      return subgraph;
    }

    const cacheTagLocalNames = new Set<string>();
    const keyLocalNames = new Set<string>();
    let hasEligibleFederationLink = false;
    let hasCacheTagImport = false;

    for (const def of doc.definitions) {
      if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
        continue;
      }
      for (const dir of def.directives || []) {
        if (dir.name.value !== 'link') {
          continue;
        }
        const url = getStringArg(dir, 'url');
        if (!url) {
          continue;
        }
        const version = parseFederationLinkVersion(url);
        if (
          !version ||
          !isAtLeastVersion(version, CACHE_TAG_MIN_FEDERATION_VERSION) ||
          isHigherVersion(version, MAX_ACCEPTED_FEDERATION_LINK_VERSION)
        ) {
          continue;
        }
        hasEligibleFederationLink = true;
        const ns = getStringArg(dir, 'as') || 'federation';
        cacheTagLocalNames.add(`${ns}__cacheTag`);
        keyLocalNames.add(`${ns}__key`);

        const importedCacheTag = findImportedLocalName(dir, '@cacheTag');
        if (importedCacheTag) {
          hasCacheTagImport = true;
          cacheTagLocalNames.add(importedCacheTag);
        }
        const importedKey = findImportedLocalName(dir, '@key');
        if (importedKey) {
          keyLocalNames.add(importedKey);
        }
      }
    }

    if (!hasEligibleFederationLink) {
      return subgraph;
    }

    let hasCacheTagUsageOrDef = hasCacheTagImport;
    if (!hasCacheTagUsageOrDef) {
      visit(doc, {
        Directive(node) {
          if (cacheTagLocalNames.has(node.name.value)) {
            hasCacheTagUsageOrDef = true;
          }
        },
        DirectiveDefinition(node) {
          if (cacheTagLocalNames.has(node.name.value)) {
            hasCacheTagUsageOrDef = true;
          }
        },
      });
    }

    if (!hasCacheTagUsageOrDef) {
      return subgraph;
    }

    const collected = validateSubgraphCacheTags(
      subgraph.name,
      doc,
      cacheTagLocalNames,
      keyLocalNames,
      errors,
    );

    if (collected.objects.size > 0 || collected.queryFields.size > 0) {
      collectedBySubgraph.set(subgraph.name, collected);
    }

    const strippedDoc = stripCacheTagFromSubgraphDoc(doc, cacheTagLocalNames);
    return {
      ...subgraph,
      typeDefs: strippedDoc,
    };
  });

  return { subgraphs, collectedBySubgraph, errors };
}

function stripCacheTagFromSubgraphDoc(
  doc: DocumentNode,
  cacheTagLocalNames: Set<string>,
): DocumentNode {
  return visit(doc, {
    DirectiveDefinition(node) {
      if (cacheTagLocalNames.has(node.name.value)) {
        return null;
      }
      return undefined;
    },
    Directive(node) {
      if (cacheTagLocalNames.has(node.name.value)) {
        return null;
      }
      if (node.name.value === 'link') {
        const url = getStringArg(node as ConstDirectiveNode, 'url');
        if (url && FEDERATION_LINK_URL_REGEX.test(url)) {
          return removeCacheTagFromFederationLink(node as ConstDirectiveNode);
        }
      }
      return undefined;
    },
  });
}

function removeCacheTagFromFederationLink(directive: ConstDirectiveNode): ConstDirectiveNode {
  const importArg = directive.arguments?.find(a => a.name.value === 'import');
  if (!importArg) {
    return directive;
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const filtered = values.filter(v => {
    if (v.kind === Kind.STRING) {
      return v.value !== '@cacheTag';
    }
    if (v.kind === Kind.OBJECT) {
      const nameField = v.fields.find(f => f.name.value === 'name');
      if (nameField?.value.kind !== Kind.STRING || nameField.value.value !== '@cacheTag') {
        return true;
      }
      const asField = v.fields.find(f => f.name.value === 'as');
      if (
        asField &&
        (asField.value.kind !== Kind.STRING ||
          !asField.value.value.startsWith('@') ||
          asField.value.value.length === 1)
      ) {
        return true;
      }
      return false;
    }
    return true;
  });
  if (filtered.length === values.length) {
    return directive;
  }
  if (filtered.length === 0) {
    return {
      ...directive,
      arguments: (directive.arguments || []).filter(a => a.name.value !== 'import'),
    };
  }
  return {
    ...directive,
    arguments: (directive.arguments || []).map(arg =>
      arg.name.value === 'import'
        ? {
            ...arg,
            value: { kind: Kind.LIST, values: filtered },
          }
        : arg,
    ),
  };
}
