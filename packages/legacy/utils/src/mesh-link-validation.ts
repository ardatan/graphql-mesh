import type { MeshProtocolFamily } from './mesh-directive-specs.js';
import {
  MESH_CORE_IMPORTABLE_DIRECTIVES,
  MESH_DEDICATED_FAMILY_DIRECTIVES,
  MESH_NEO4J_DIRECTIVE_NAMES,
} from './mesh-directive-specs.js';
import {
  assertSupportedMeshSpec,
  isMeshSpecLinkUrl,
  MESH_SUPPORTED_SPEC_VERSIONS,
  meshSpecUrl,
  parseMeshSpecUrl,
  type MeshSpecLinkArgs,
} from './mesh-spec.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function getImportedDirectiveName(entry: unknown): string | null {
  if (typeof entry === 'string') {
    return entry.startsWith('@') ? entry.slice(1) : entry;
  }
  if (entry && typeof entry === 'object' && 'name' in entry) {
    const name = (entry as { name?: unknown }).name;
    if (typeof name === 'string') {
      return name.startsWith('@') ? name.slice(1) : name;
    }
  }
  return null;
}

/** `@link` import entries that name a directive (`@sql`), as opposed to a type (`SqlKind`). */
export function isDirectiveImport(entry: unknown): boolean {
  const raw =
    typeof entry === 'string'
      ? entry
      : entry && typeof entry === 'object'
        ? (entry as { name?: unknown }).name
        : undefined;
  return typeof raw === 'string' && raw.startsWith('@');
}

export function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Per-link contract: malformed Mesh URLs, unsupported versions, and directives imported
 * from a spec family that does not own them.
 */
export function validateMeshSpecLinks(
  links: MeshSpecLinkArgs[],
  opts: { consumer: string; isNeo4jSubgraph: boolean; fail: MeshDirectiveFailFn },
): void {
  const { consumer, isNeo4jSubgraph, fail } = opts;
  for (const link of links) {
    const url = link?.url;
    if (typeof url !== 'string') continue;
    const parsed = parseMeshSpecUrl(url);
    if (!parsed) {
      if (isMeshSpecLinkUrl(url)) {
        fail(
          `invalid Mesh @link URL "${url}" on schema; expected https://specs.graphql-mesh.dev/<family>/v0.1`,
          'link',
        );
      }
      continue;
    }
    try {
      assertSupportedMeshSpec({
        name: parsed.name,
        supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
        links: [link],
        required: true,
        consumer,
        acceptLegacyCore: true,
      });
    } catch (err) {
      fail((err as Error).message.replace(/^[^:]+:\s*/, ''), parsed.name);
    }
    if (!parsed.legacy && link.import != null) {
      for (const entry of asArray(link.import)) {
        const imported = getImportedDirectiveName(entry);
        if (!imported) continue;
        const dedicatedFamily =
          MESH_DEDICATED_FAMILY_DIRECTIVES.get(imported) ??
          (isNeo4jSubgraph && MESH_NEO4J_DIRECTIVE_NAMES.has(imported) ? 'neo4j' : undefined);
        const importedFromCore =
          parsed.name === 'core' && MESH_CORE_IMPORTABLE_DIRECTIVES.has(imported);
        if (dedicatedFamily && parsed.name !== dedicatedFamily && !importedFromCore) {
          fail(
            `@${imported} belongs to ${meshSpecUrl(dedicatedFamily)}, not ${parsed.name}/${parsed.version}`,
            imported,
          );
        }
      }
    }
  }
}

/** Require core, pubsub, and protocol `@link` entries when their directives are used. */
export function validateRequiredMeshLinks(opts: {
  links: MeshSpecLinkArgs[];
  consumer: string;
  fail: MeshDirectiveFailFn;
  sawCoreUsage: boolean;
  sawPubSubUsage: boolean;
  usedProtocolFamilies: ReadonlySet<MeshProtocolFamily>;
  requireCoreLinkForUsages: boolean;
  requireProtocolLinkForUsages: boolean;
}): void {
  const {
    links,
    consumer,
    fail,
    sawCoreUsage,
    sawPubSubUsage,
    usedProtocolFamilies,
    requireCoreLinkForUsages,
    requireProtocolLinkForUsages,
  } = opts;

  if (requireCoreLinkForUsages && sawCoreUsage) {
    try {
      assertSupportedMeshSpec({
        name: 'core',
        supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
        links,
        required: true,
        consumer,
        acceptLegacyCore: true,
      });
    } catch (err) {
      fail(
        `Mesh core directives are used but no supported core @link was found. ${
          (err as Error).message
        }`,
        'core',
      );
    }
  }

  if (requireCoreLinkForUsages && sawPubSubUsage) {
    try {
      assertSupportedMeshSpec({
        name: 'pubsub',
        supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
        links,
        required: true,
        consumer,
        acceptLegacyCore: false,
      });
    } catch (err) {
      fail(
        `Mesh pubsub directives are used but no supported pubsub @link was found. ${
          (err as Error).message
        }`,
        'pubsub',
      );
    }
  }

  if (requireProtocolLinkForUsages) {
    for (const family of usedProtocolFamilies) {
      try {
        assertSupportedMeshSpec({
          name: family,
          supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
          links,
          required: true,
          consumer,
          acceptLegacyCore: false,
        });
      } catch (err) {
        fail(
          `Mesh ${family} directives are used but no supported ${family} @link was found. ${
            (err as Error).message
          }`,
          family,
        );
      }
    }
  }
}

/** Local names under which a core `@link` imports `@source` (`source`, or its alias such as `src`). */
export function getCoreSourceLocalNames(links: MeshSpecLinkArgs[]): Set<string> {
  const names = new Set<string>();
  for (const link of links) {
    const parsed = parseMeshSpecUrl(link?.url);
    if (!parsed || parsed.name !== 'core' || link.import == null) continue;
    for (const entry of asArray(link.import)) {
      if (!isDirectiveImport(entry) || getImportedDirectiveName(entry) !== 'source') continue;
      const alias = entry && typeof entry === 'object' ? (entry as { as?: unknown }).as : undefined;
      names.add(typeof alias === 'string' ? alias.replace(/^@/, '') : 'source');
    }
  }
  return names;
}

/** Local directive name -> original Mesh directive name for aliased Mesh `@link` imports. */
export function getMeshDirectiveAliases(links: MeshSpecLinkArgs[]): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const link of links) {
    if (!parseMeshSpecUrl(link?.url) || link.import == null) continue;
    for (const entry of asArray(link.import)) {
      if (!isDirectiveImport(entry)) continue;
      const original = getImportedDirectiveName(entry);
      const alias = entry && typeof entry === 'object' ? (entry as { as?: unknown }).as : undefined;
      if (!original || typeof alias !== 'string') continue;
      const local = alias.replace(/^@/, '');
      if (local !== original) aliases.set(local, original);
    }
  }
  return aliases;
}
