import {
  GraphQLError,
  Kind,
  visit,
  type ASTNode,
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
import {
  asArray,
  collectImportedLocalNames,
  constDirectiveArgsToJs,
  getImportedDirectiveName,
  getImportedLocalNameFor,
  getLinkAsNamespace,
  namespacedDirectiveName,
} from './directive-utils.js';

const REMOVED_PACKED_DIRECTIVE_NAME = 'extraSchemaDefinitionDirective';
const MESH_PUBSUB_USAGE_NAMES = new Set(['pubsubOperation', 'pubsubPublish']);
const MESH_PUBSUB_CANONICALS = ['@pubsubOperation', '@pubsubPublish'] as const;

const TYPE_KINDS_FOR_PLACEMENT = new Set([
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INTERFACE_TYPE_DEFINITION,
  Kind.INTERFACE_TYPE_EXTENSION,
  Kind.SCALAR_TYPE_DEFINITION,
  Kind.SCALAR_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
  Kind.ENUM_TYPE_EXTENSION,
  Kind.UNION_TYPE_DEFINITION,
  Kind.UNION_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
]);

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
  const meshHoistLocalNames = new Set<string>();
  const meshPubSubLocalNames = new Set<string>();
  const externalPubSubLocalNames = new Set<string>();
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
        // Non-Mesh @link importing Mesh-looking names: do not treat as Mesh PubSub.
        if (linkArgs.import != null) {
          collectImportedLocalNames(
            linkArgs.import,
            MESH_PUBSUB_CANONICALS,
            externalPubSubLocalNames,
          );
        }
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

      const isCoreLink = parsed.name === 'core' || parsed.legacy;
      const namespace = getLinkAsNamespace(args);
      if (isCoreLink && namespace) {
        meshHoistLocalNames.add(namespacedDirectiveName(namespace, 'hoist'));
        meshTransportLocalNames.add(namespacedDirectiveName(namespace, 'transport'));
      }

      if (linkArgs.import != null) {
        for (const entry of asArray(linkArgs.import)) {
          const hoistName = getImportedLocalNameFor(entry, '@hoist');
          if (hoistName) {
            // @hoist belongs to Mesh core. Non-core Mesh imports are rejected; only
            // core (including legacy) imports feed the pathConfig array check.
            if (isCoreLink) {
              meshHoistLocalNames.add(hoistName);
            } else {
              pushMeshError(
                `@hoist belongs to ${meshSpecUrl('core')}, not ${parsed.name}/${parsed.version}`,
                dir,
              );
            }
          }
          const transportName = getImportedLocalNameFor(entry, '@transport');
          if (transportName) {
            meshTransportLocalNames.add(transportName);
          }
        }
        collectImportedLocalNames(linkArgs.import, MESH_PUBSUB_CANONICALS, meshPubSubLocalNames);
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
    }
  }

  const transportDef = directiveDefs.get('transport');
  const hasPublicNonSchemaTransportDef = Boolean(
    transportDef?.locations.some(loc => loc.value !== 'SCHEMA'),
  );
  const isMeshTransportName = (name: string) =>
    meshTransportLocalNames.has(name) || (name === 'transport' && !hasPublicNonSchemaTransportDef);
  // Mesh PubSub is FIELD_DEFINITION-only. Linked imports (including aliases) count as
  // Mesh; bare legacy names count only when not imported from a non-Mesh @link and the
  // local definition is absent or FIELD_DEFINITION-only.
  const isMeshPubSubName = (name: string) => {
    if (meshPubSubLocalNames.has(name)) {
      return true;
    }
    if (!MESH_PUBSUB_USAGE_NAMES.has(name) || externalPubSubLocalNames.has(name)) {
      return false;
    }
    const def = directiveDefs.get(name);
    return !def || def.locations.every(loc => loc.value === 'FIELD_DEFINITION');
  };

  for (const def of doc.definitions) {
    if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      for (const dir of def.directives || []) {
        if (isMeshPubSubName(dir.name.value)) {
          sawPubSubUsage = true;
        }
      }
      continue;
    }
    if (!TYPE_KINDS_FOR_PLACEMENT.has(def.kind) || !('name' in def) || !def.name) {
      continue;
    }
    const typeName = def.name.value;
    for (const dir of def.directives || []) {
      if (isMeshPubSubName(dir.name.value)) {
        sawPubSubUsage = true;
      }
      if (isMeshTransportName(dir.name.value)) {
        pushMeshError(`@transport is SCHEMA-only; found on type "${typeName}"`, dir);
      }
    }
    if (!('fields' in def) || !def.fields) {
      continue;
    }
    for (const field of def.fields) {
      if (field.kind !== Kind.FIELD_DEFINITION && field.kind !== Kind.INPUT_VALUE_DEFINITION) {
        continue;
      }
      const fieldName = field.name.value;
      for (const dir of field.directives || []) {
        if (isMeshPubSubName(dir.name.value)) {
          sawPubSubUsage = true;
        }
        if (isMeshTransportName(dir.name.value)) {
          pushMeshError(
            `@transport is SCHEMA-only; found on field "${typeName}.${fieldName}"`,
            dir,
          );
        }
        if (meshHoistLocalNames.has(dir.name.value)) {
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
