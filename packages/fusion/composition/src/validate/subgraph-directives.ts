import {
  GraphQLError,
  Kind,
  visit,
  type ASTNode,
  type ConstDirectiveNode,
  type ConstValueNode,
  type DirectiveDefinitionNode,
  type DocumentNode,
} from 'graphql';
import {
  assertSupportedMeshSpec,
  MESH_SUPPORTED_SPEC_VERSIONS,
  meshSpecUrl,
  parseMeshSpecUrl,
  validateTransportArgs,
  type MeshSpecLinkArgs,
} from '@graphql-mesh/utils';

const REMOVED_PACKED_DIRECTIVE_NAME = 'extraSchemaDefinitionDirective';
const MESH_PUBSUB_USAGE_NAMES = new Set(['pubsubOperation', 'pubsubPublish']);

/**
 * Reject subgraph inputs that still carry the removed `@extraSchemaDefinitionDirective`
 * wrapper instead of applying SCHEMA directives directly on `schema`.
 */
export function assertNoPackedSchemaDirectives(subgraphName: string, doc: DocumentNode): void {
  visit(doc, {
    Directive(node) {
      if (node.name.value === REMOVED_PACKED_DIRECTIVE_NAME) {
        throw new GraphQLError(
          `Subgraph "${subgraphName}" uses the removed @${REMOVED_PACKED_DIRECTIVE_NAME} packing. Mesh no longer reads it. Re-compose the subgraph so SCHEMA directives such as @transport and @source are applied directly on "schema" (the in-memory schema directive path), and remove @${REMOVED_PACKED_DIRECTIVE_NAME} from the SDL.`,
          { extensions: { code: 'REMOVED_PACKED_SCHEMA_DIRECTIVE' } },
        );
      }
    },
  });
}

/**
 * Validate raw Mesh `@transport` directive arguments, throwing a `GraphQLError`
 * with subgraph context on the first violation.
 */
export function assertValidTransportArgs(
  transport: Record<string, unknown> | null | undefined,
  subgraphName: string,
): void {
  validateTransportArgs(transport, (message, directive) => {
    throw new GraphQLError(
      `${message} (subgraph: ${subgraphName}${directive ? `, directive: @${directive}` : ''})`,
    );
  });
}

export function validateMeshDirectivesOnDocument(
  subgraphName: string,
  doc: DocumentNode,
  errors: GraphQLError[],
): void {
  const consumer = `@graphql-mesh/fusion-composition(subgraph: ${subgraphName})`;
  const directiveDefs = new Map<string, DirectiveDefinitionNode>();
  const links: MeshSpecLinkArgs[] = [];
  const meshTransportLocalNames = new Set<string>();
  let sawPubSubUsage = false;

  const pushMeshError = (message: string, node?: ASTNode) => {
    errors.push(
      new GraphQLError(`${consumer}: ${message}`, {
        nodes: node,
        extensions: { code: 'INVALID_MESH_DIRECTIVE' },
      }),
    );
  };

  for (const def of doc.definitions) {
    if (def.kind === Kind.DIRECTIVE_DEFINITION) {
      directiveDefs.set(def.name.value, def);
      continue;
    }
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (MESH_PUBSUB_USAGE_NAMES.has(dir.name.value)) {
        sawPubSubUsage = true;
      }
      if (dir.name.value !== 'link') {
        continue;
      }
      const args = constDirectiveArgsToJs(dir);
      const url = typeof args.url === 'string' ? args.url : undefined;
      if (!url) {
        continue;
      }
      const linkArgs: MeshSpecLinkArgs = {
        url,
        import: args.import as MeshSpecLinkArgs['import'],
      };
      links.push(linkArgs);

      const parsed = parseMeshSpecUrl(url);
      if (!parsed) {
        continue;
      }
      try {
        assertSupportedMeshSpec({
          name: parsed.name,
          supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
          links: [linkArgs],
          required: true,
          consumer,
          acceptLegacyCore: true,
        });
      } catch (err) {
        pushMeshError((err as Error).message.replace(/^[^:]+:\s*/, ''), dir);
      }

      if (parsed.name === 'core' && !parsed.legacy && linkArgs.import != null) {
        for (const entry of asArray(linkArgs.import)) {
          const imported = getImportedDirectiveName(entry);
          if (imported && MESH_PUBSUB_USAGE_NAMES.has(imported)) {
            pushMeshError(
              `@${imported} belongs to ${meshSpecUrl('pubsub')}, not ${parsed.name}/${parsed.version}`,
              dir,
            );
          }
        }
      }

      if (linkArgs.import != null) {
        for (const entry of asArray(linkArgs.import)) {
          const localName = getImportedLocalNameFor(entry, '@transport');
          if (localName) {
            meshTransportLocalNames.add(localName);
          }
        }
      }
    }
  }

  const transportDef = directiveDefs.get('transport');
  const hasPublicNonSchemaTransportDef = Boolean(
    transportDef?.locations.some(loc => loc.value !== 'SCHEMA'),
  );
  const isMeshTransportName = (name: string) =>
    meshTransportLocalNames.has(name) || (name === 'transport' && !hasPublicNonSchemaTransportDef);

  for (const def of doc.definitions) {
    if (def.kind !== Kind.OBJECT_TYPE_DEFINITION && def.kind !== Kind.OBJECT_TYPE_EXTENSION) {
      continue;
    }
    const typeName = def.name.value;
    for (const dir of def.directives || []) {
      if (MESH_PUBSUB_USAGE_NAMES.has(dir.name.value)) {
        sawPubSubUsage = true;
      }
      if (isMeshTransportName(dir.name.value)) {
        pushMeshError(`@transport is SCHEMA-only; found on type "${typeName}"`, dir);
      }
    }
    for (const field of def.fields || []) {
      const fieldName = field.name.value;
      for (const dir of field.directives || []) {
        if (MESH_PUBSUB_USAGE_NAMES.has(dir.name.value)) {
          sawPubSubUsage = true;
        }
        if (isMeshTransportName(dir.name.value)) {
          pushMeshError(
            `@transport is SCHEMA-only; found on field "${typeName}.${fieldName}"`,
            dir,
          );
        }
        if (dir.name.value === 'hoist') {
          const pathConfigArg = dir.arguments?.find(a => a.name.value === 'pathConfig');
          if (
            pathConfigArg &&
            pathConfigArg.value.kind !== Kind.NULL &&
            pathConfigArg.value.kind !== Kind.LIST
          ) {
            pushMeshError(`@hoist.pathConfig must be an array on ${typeName}.${fieldName}`, dir);
          }
        }
      }
    }
  }

  if (sawPubSubUsage) {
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
      pushMeshError(
        `Mesh pubsub directives are used but no supported pubsub @link was found. ${(err as Error).message}`,
      );
    }
  }
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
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

function getImportedLocalNameFor(entry: unknown, canonicalName: string): string | undefined {
  const bareCanonical = canonicalName.startsWith('@') ? canonicalName.slice(1) : canonicalName;
  if (typeof entry === 'string' && entry === canonicalName) {
    return bareCanonical;
  }
  if (entry && typeof entry === 'object' && 'name' in entry) {
    const { name, as } = entry as { name?: unknown; as?: unknown };
    if (name !== canonicalName) {
      return undefined;
    }
    if (typeof as === 'string' && as.length > 0) {
      return as.startsWith('@') ? as.slice(1) : as;
    }
    return bareCanonical;
  }
  return undefined;
}

function constDirectiveArgsToJs(directive: ConstDirectiveNode): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const arg of directive.arguments || []) {
    out[arg.name.value] = constValueToJs(arg.value);
  }
  return out;
}

function constValueToJs(value: ConstValueNode): unknown {
  switch (value.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN:
    case Kind.ENUM:
      return value.value;
    case Kind.INT:
      return parseInt(value.value, 10);
    case Kind.FLOAT:
      return parseFloat(value.value);
    case Kind.NULL:
      return null;
    case Kind.LIST:
      return value.values.map(constValueToJs);
    case Kind.OBJECT: {
      const obj: Record<string, unknown> = Object.create(null);
      for (const field of value.fields) {
        obj[field.name.value] = constValueToJs(field.value);
      }
      return obj;
    }
    default:
      return undefined;
  }
}
