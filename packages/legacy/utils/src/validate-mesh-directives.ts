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
import { validateMeshDirectiveArgs } from './mesh-directive-arg-validators.js';
import { validateMeshDirectiveLocation } from './mesh-directive-locations.js';
import {
  isMeshStitchingSourceArgs,
  MESH_CORE_USAGE_NAMES,
  MESH_NEO4J_DIRECTIVE_NAMES,
  MESH_PROTOCOL_DIRECTIVE_FAMILIES,
  MESH_PUBSUB_USAGE_NAMES,
  type MeshDirectiveLocation,
  type MeshProtocolFamily,
} from './mesh-directive-specs.js';
import {
  asArray,
  getCoreSourceLocalNames,
  getMeshDirectiveAliases,
  validateMeshSpecLinks,
  validateRequiredMeshLinks,
} from './mesh-link-validation.js';
import { parseMeshSpecUrl, type MeshSpecLinkArgs } from './mesh-spec.js';
import { resolveAllowedTransportKinds, validateTransportArgs } from './validate-transport-args.js';

export {
  validateTransportArgs,
  type ValidateTransportArgsOptions,
} from './validate-transport-args.js';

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

export interface MeshDirectiveValidationIssue {
  message: string;
  directive?: string;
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
  const directiveAliases = getMeshDirectiveAliases(links);
  const transportLocalNames = [
    'transport',
    ...[...directiveAliases]
      .filter(([, original]) => original === 'transport')
      .map(([local]) => local),
  ];
  const transports = transportLocalNames.flatMap(localName => asArray(schemaDirs[localName]));

  const isNeo4jSubgraph =
    transports.some(
      t => t != null && typeof t === 'object' && (t as { kind?: unknown }).kind === 'neo4j',
    ) || links.some(link => parseMeshSpecUrl(link?.url)?.name === 'neo4j');

  validateMeshSpecLinks(links, { consumer, isNeo4jSubgraph, fail });

  const sourceOwnedNames = getCoreSourceLocalNames(links);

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
    for (const [localName, rawValue] of Object.entries(dirs)) {
      const entries = asArray(rawValue);
      if (entries.length === 0) continue;

      // Aliased Mesh imports (`{ name: "@sql", as: "@db" }`) validate as the original directive;
      // `@meshSource` is already the Mesh-owned alias of `@source`.
      const name =
        localName === 'meshSource' ? localName : (directiveAliases.get(localName) ?? localName);
      const meshOwnsSource = sourceOwnedNames.has(localName);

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
        if (name === 'source' && isMeshStitchingSourceArgs(entry, meshOwnsSource)) {
          sawCoreUsage = true;
        }
        validateMeshDirectiveLocation(
          name,
          location,
          coordinate,
          entry,
          isNeo4jSubgraph,
          fail,
          meshOwnsSource,
        );
        if (name !== 'transport') {
          validateMeshDirectiveArgs(name, entry, coordinate, isNeo4jSubgraph, fail, meshOwnsSource);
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

  for (const directive of schema.getDirectives()) {
    for (const arg of directive.args) {
      inspectDirectives(
        getDirectiveExtensions(arg, schema),
        'ARGUMENT_DEFINITION',
        `argument "@${directive.name}(${arg.name}:)"`,
      );
    }
  }

  validateRequiredMeshLinks({
    links,
    consumer,
    fail,
    sawCoreUsage,
    sawPubSubUsage,
    usedProtocolFamilies,
    requireCoreLinkForUsages,
    requireProtocolLinkForUsages,
  });

  return issues;
}
