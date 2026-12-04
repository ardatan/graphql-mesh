import {
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
  type GraphQLSchema,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import {
  validateMeshDirectiveArgs,
  validateMeshDirectiveLocation,
} from './mesh-directive-arg-validators.js';
import {
  isMeshStitchingSourceArgs,
  KNOWN_MESH_TRANSPORT_KINDS,
  MESH_CORE_USAGE_NAMES,
  MESH_DEDICATED_FAMILY_DIRECTIVES,
  MESH_NEO4J_DIRECTIVE_NAMES,
  MESH_PROTOCOL_DIRECTIVE_FAMILIES,
  MESH_PUBSUB_USAGE_NAMES,
  type MeshDirectiveLocation,
  type MeshProtocolFamily,
} from './mesh-directive-specs.js';
import {
  assertSupportedMeshSpec,
  isMeshSpecLinkUrl,
  MESH_SUPPORTED_SPEC_VERSIONS,
  meshSpecUrl,
  parseMeshSpecUrl,
  type MeshSpecLinkArgs,
} from './mesh-spec.js';

export interface ValidateMeshDirectivesOptions {
  /** Label for error messages. */
  consumer?: string;
  /**
   * When true, require a Mesh `core` `@link` if any Mesh core directive is used.
   * @default true (false in soft mode)
   */
  requireCoreLinkForUsages?: boolean;
  /**
   * When true, require the matching protocol `@link` (`sql/v0.1`, `mongo/v0.1`,
   * `thrift/v0.1`, `protobuf/v0.1`, `neo4j/v0.1`) when protocol directives are used.
   * @default true (false in soft mode)
   */
  requireProtocolLinkForUsages?: boolean;
  /**
   * Allowed `@transport(kind:)` values. Defaults to {@link KNOWN_MESH_TRANSPORT_KINDS}
   * in strict mode and `false` (no allowlist check) in soft mode.
   */
  allowedTransportKinds?: ReadonlySet<string> | readonly string[] | false;
  /**
   * Soft mode: do not require Mesh `@link` entries when usages are present
   * (unified-graph extract may omit links) and skip unknown transport-kind rejection.
   * Directive shape, location, binder syntax, wrong-family imports, and unsupported
   * spec version errors still throw.
   * @default false
   */
  soft?: boolean;
}

export interface ValidateTransportArgsOptions {
  /**
   * Allowed `@transport(kind:)` values. Defaults to {@link KNOWN_MESH_TRANSPORT_KINDS}.
   * Pass `false` to skip the kind allowlist check.
   */
  allowedTransportKinds?: ReadonlySet<string> | readonly string[] | false;
}

export interface MeshDirectiveValidationIssue {
  message: string;
  directive?: string;
}

function getImportedDirectiveName(entry: unknown): string | null {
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

function resolveAllowedTransportKinds(
  opt: ReadonlySet<string> | readonly string[] | false | undefined,
  defaultAllowlist: boolean,
): ReadonlySet<string> | false {
  if (opt === false) return false;
  if (opt == null) return defaultAllowlist ? KNOWN_MESH_TRANSPORT_KINDS : false;
  return opt instanceof Set ? opt : new Set(opt);
}

/**
 * Validate Mesh directive syntax, locations, arguments, binder expressions, and
 * `@link` spec contracts on a subgraph or unified schema.
 *
 * Throws on the first error with the offending directive and GraphQL coordinate.
 */
export function validateMeshDirectives(
  schema: GraphQLSchema,
  options: ValidateMeshDirectivesOptions = {},
): MeshDirectiveValidationIssue[] {
  const consumer = options.consumer || 'Mesh';
  const soft = options.soft === true;
  const requireCoreLinkForUsages = options.requireCoreLinkForUsages !== false && !soft;
  const requireProtocolLinkForUsages = options.requireProtocolLinkForUsages !== false && !soft;
  const allowedTransportKinds = resolveAllowedTransportKinds(options.allowedTransportKinds, !soft);
  const issues: MeshDirectiveValidationIssue[] = [];

  const fail = (message: string, directive?: string) => {
    const issue = { message: `${consumer}: ${message}`, directive };
    issues.push(issue);
    throw new Error(issue.message);
  };

  const schemaDirs = getDirectiveExtensions(schema) || {};
  const links = (schemaDirs.link || []) as MeshSpecLinkArgs[];
  const transports = asArray(schemaDirs.transport);

  const isNeo4jSubgraph =
    transports.some(
      t => t != null && typeof t === 'object' && (t as { kind?: unknown }).kind === 'neo4j',
    ) || links.some(link => parseMeshSpecUrl(link?.url)?.name === 'neo4j');

  // Spec URL contract: every Mesh `@link` must parse, use a supported version,
  // and import directives from their owning Mesh spec family.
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
        if (dedicatedFamily && parsed.name !== dedicatedFamily) {
          fail(
            `@${imported} belongs to ${meshSpecUrl(dedicatedFamily)}, not ${parsed.name}/${parsed.version}`,
            imported,
          );
        }
      }
    }
  }

  // Schema-level `@transport` args.
  for (const transport of transports) {
    validateTransportArgs(transport, fail, { allowedTransportKinds });
  }

  let sawCoreUsage = transports.length > 0;
  let sawPubSubUsage = false;
  const usedProtocolFamilies = new Set<MeshProtocolFamily>();

  const inspectDirectives = (
    dirs: Record<string, unknown> | undefined,
    location: MeshDirectiveLocation,
    coordinate: string,
  ) => {
    if (!dirs) return;
    for (const [name, rawValue] of Object.entries(dirs)) {
      const entries = asArray(rawValue);
      if (entries.length === 0) continue;

      if (MESH_CORE_USAGE_NAMES.has(name)) {
        sawCoreUsage = true;
      }
      if (MESH_PUBSUB_USAGE_NAMES.has(name)) {
        sawPubSubUsage = true;
      }
      const protocolFamily = MESH_PROTOCOL_DIRECTIVE_FAMILIES.get(name);
      if (protocolFamily) {
        usedProtocolFamilies.add(protocolFamily);
      }
      if (isNeo4jSubgraph && MESH_NEO4J_DIRECTIVE_NAMES.has(name)) {
        usedProtocolFamilies.add('neo4j');
      }

      for (const entry of entries) {
        if (name === 'source' && isMeshStitchingSourceArgs(entry)) {
          sawCoreUsage = true;
        }
        validateMeshDirectiveLocation(name, location, coordinate, entry, isNeo4jSubgraph, fail);
        if (name !== 'transport') {
          validateMeshDirectiveArgs(name, entry, coordinate, isNeo4jSubgraph, fail);
        }
      }
    }
  };

  inspectDirectives(schemaDirs, 'SCHEMA', 'schema');

  const typeMap = schema.getTypeMap();
  for (const typeName in typeMap) {
    if (typeName.startsWith('__')) continue;
    const type = typeMap[typeName];
    if (!type) continue;

    if (isObjectType(type)) {
      inspectDirectives(getDirectiveExtensions(type, schema), 'OBJECT', `type "${type.name}"`);
      for (const [fieldName, field] of Object.entries(type.getFields())) {
        inspectDirectives(
          getDirectiveExtensions(field, schema),
          'FIELD_DEFINITION',
          `field "${type.name}.${fieldName}"`,
        );
        for (const arg of field.args) {
          inspectDirectives(
            getDirectiveExtensions(arg, schema),
            'ARGUMENT_DEFINITION',
            `argument "${type.name}.${fieldName}(${arg.name}:)"`,
          );
        }
      }
    } else if (isInterfaceType(type)) {
      inspectDirectives(
        getDirectiveExtensions(type, schema),
        'INTERFACE',
        `interface "${type.name}"`,
      );
      for (const [fieldName, field] of Object.entries(type.getFields())) {
        inspectDirectives(
          getDirectiveExtensions(field, schema),
          'FIELD_DEFINITION',
          `field "${type.name}.${fieldName}"`,
        );
        for (const arg of field.args) {
          inspectDirectives(
            getDirectiveExtensions(arg, schema),
            'ARGUMENT_DEFINITION',
            `argument "${type.name}.${fieldName}(${arg.name}:)"`,
          );
        }
      }
    } else if (isUnionType(type)) {
      inspectDirectives(getDirectiveExtensions(type, schema), 'UNION', `union "${type.name}"`);
    } else if (isEnumType(type)) {
      inspectDirectives(getDirectiveExtensions(type, schema), 'ENUM', `enum "${type.name}"`);
      for (const enumValue of type.getValues()) {
        inspectDirectives(
          getDirectiveExtensions(enumValue, schema),
          'ENUM_VALUE',
          `enum value "${type.name}.${enumValue.name}"`,
        );
      }
    } else if (isScalarType(type)) {
      inspectDirectives(getDirectiveExtensions(type, schema), 'SCALAR', `scalar "${type.name}"`);
    } else if (isInputObjectType(type)) {
      inspectDirectives(
        getDirectiveExtensions(type, schema),
        'INPUT_OBJECT',
        `input "${type.name}"`,
      );
      for (const [fieldName, inputField] of Object.entries(type.getFields())) {
        inspectDirectives(
          getDirectiveExtensions(inputField, schema),
          'INPUT_FIELD_DEFINITION',
          `input field "${type.name}.${fieldName}"`,
        );
      }
    }
  }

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

  return issues;
}

export function validateTransportArgs(
  transport: Record<string, unknown> | null | undefined,
  fail: (message: string, directive?: string) => void,
  options: ValidateTransportArgsOptions = {},
) {
  if (transport == null || typeof transport !== 'object' || Array.isArray(transport)) {
    fail('@transport args must be an object', 'transport');
    return;
  }
  const allowedKinds = resolveAllowedTransportKinds(options.allowedTransportKinds, true);
  if (
    transport.kind == null ||
    (typeof transport.kind === 'string' && transport.kind.trim() === '')
  ) {
    // Lean join may emit options/headers-only `@transport` for Connectors;
    // Gateway infers `kind: "connect"` from join connect/source.
    const inferredConnect = transport.options != null || transport.headers != null;
    if (!inferredConnect) {
      fail('@transport.kind is required', 'transport');
    }
  } else if (typeof transport.kind !== 'string') {
    fail('@transport.kind must be a string', 'transport');
  } else if (allowedKinds !== false && !allowedKinds.has(transport.kind)) {
    fail(
      `@transport.kind "${transport.kind}" on schema is not a recognized Mesh transport kind (known kinds: ${[...allowedKinds].sort().join(', ')})`,
      'transport',
    );
  }
  if (transport.subgraph != null) {
    if (typeof transport.subgraph !== 'string') {
      fail('@transport.subgraph must be a string', 'transport');
    } else if (!transport.subgraph.trim()) {
      fail('@transport.subgraph must be a non-empty string on schema', 'transport');
    }
  }
  if (transport.location != null && typeof transport.location !== 'string') {
    fail('@transport.location must be a string', 'transport');
  }
  if (
    transport.options != null &&
    (typeof transport.options !== 'object' || Array.isArray(transport.options))
  ) {
    fail('@transport.options must be an object', 'transport');
  }
  if (transport.headers != null) {
    if (!Array.isArray(transport.headers)) {
      fail('@transport.headers must be an array', 'transport');
    } else {
      for (let i = 0; i < transport.headers.length; i++) {
        const pair = transport.headers[i];
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== 'string' ||
          typeof pair[1] !== 'string'
        ) {
          fail(
            `@transport.headers[${i}] must be a [name, value] string pair on schema`,
            'transport',
          );
        }
      }
    }
  }
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}
