import type {
  ConstArgumentNode,
  ConstDirectiveNode,
  ConstValueNode,
  DefinitionNode,
  DocumentNode,
  ObjectTypeDefinitionNode,
  ObjectTypeExtensionNode,
} from 'graphql';
import { Kind, parse, print, visit } from 'graphql';
import { composeAnnotatedSubgraphs } from '@graphql-mesh/fusion-composition';
import { isMeshSpecLinkUrl, MESH_CORE_SPEC_URL } from '@graphql-mesh/utils';
import { astFromValueUntyped } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { transformSupergraphToPublicSchema } from '@theguild/federation-composition';

export interface HiveSubgraphInput {
  sdl: string;
  name: string;
  url?: string | null;
}

export interface CompositionError {
  message: string;
  source: 'composition' | 'graphql';
}

export interface CompositionSuccess {
  type: 'success';
  result: {
    supergraph: string;
    sdl: string;
  };
}

export interface CompositionFailure {
  type: 'failure';
  result: {
    errors: CompositionError[];
  };
}

export type CompositionResponse = CompositionSuccess | CompositionFailure;

const CONNECT_SPEC_PREFIX = 'https://specs.apollo.dev/connect';
const FEDERATION_SPEC_PREFIX = 'https://specs.apollo.dev/federation/';
const FEDERATION_LOOKUP_SPEC_PREFIX = 'https://graphql.github.io/graphql-federation-spec/';

const EXTRA_SCHEMA_DIRECTIVE_SUPPORT_SDL = /* GraphQL */ `
  scalar _DirectiveExtensions
  directive @extraSchemaDefinitionDirective(directives: _DirectiveExtensions) repeatable on OBJECT
`;

const MESH_PUBLIC_COMPANION_TYPES = new Set([
  'TransportOptions',
  '_DirectiveExtensions',
  'ThriftMessageType',
  'SqlKind',
  'FieldSelectionMap',
]);

const EXECUTABLE_DIRECTIVE_LOCATIONS = new Set([
  'QUERY',
  'MUTATION',
  'SUBSCRIPTION',
  'FIELD',
  'FRAGMENT_DEFINITION',
  'FRAGMENT_SPREAD',
  'INLINE_FRAGMENT',
  'VARIABLE_DEFINITION',
]);

/**
 * Compose subgraphs received from Hive Console using the same Mesh composition
 * pipeline as `mesh compose` (`composeAnnotatedSubgraphs`).
 */
export function composeSubgraphsForHive(subgraphs: HiveSubgraphInput[]): CompositionResponse {
  if (!Array.isArray(subgraphs) || subgraphs.length === 0) {
    return failure('Expected a non-empty array of subgraphs.');
  }

  const serviceDefinitions: ServiceDefinition[] = [];
  for (let i = 0; i < subgraphs.length; i++) {
    const entry = subgraphs[i];
    if (!entry || typeof entry !== 'object') {
      return failure(`Subgraph at index ${i} must be an object with "name" and "sdl".`);
    }
    if (typeof entry.name !== 'string' || entry.name.trim().length === 0) {
      return failure(`Subgraph at index ${i} is missing a non-empty "name".`);
    }
    if (typeof entry.sdl !== 'string' || entry.sdl.trim().length === 0) {
      return failure(`Subgraph "${entry.name}" is missing a non-empty "sdl".`);
    }
    if (entry.url != null && typeof entry.url !== 'string') {
      return failure(`Subgraph "${entry.name}" has an invalid "url" (expected string).`);
    }

    let document: DocumentNode;
    try {
      document = parse(entry.sdl, { noLocation: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return failure(`Failed to parse SDL for subgraph "${entry.name}": ${message}`, 'graphql');
    }

    let prepared: { document: DocumentNode; url: string | undefined };
    try {
      prepared = prepareSubgraphDocument(document, entry.name, entry.url ?? undefined);
    } catch (error) {
      return failureFromCaughtError(error);
    }

    serviceDefinitions.push({
      name: entry.name,
      typeDefs: prepared.document,
      url: prepared.url,
    });
  }

  let composed: ReturnType<typeof composeAnnotatedSubgraphs>;
  try {
    composed = composeAnnotatedSubgraphs(serviceDefinitions);
  } catch (error) {
    return failureFromCaughtError(error);
  }

  if (composed.errors?.length) {
    return {
      type: 'failure',
      result: {
        errors: composed.errors.map(error => ({
          message: error instanceof Error ? error.message : String(error),
          source: 'composition',
        })),
      },
    };
  }

  if (!composed.supergraphSdl) {
    return failure('Composition produced an empty supergraph SDL.');
  }

  try {
    const publicSdl = extractPublicSdl(composed.supergraphSdl);
    return {
      type: 'success',
      result: {
        supergraph: composed.supergraphSdl,
        sdl: publicSdl,
      },
    };
  } catch (error) {
    return failureFromCaughtError(error);
  }
}

function failure(
  message: string,
  source: CompositionError['source'] = 'composition',
): CompositionFailure {
  return {
    type: 'failure',
    result: {
      errors: [{ message, source }],
    },
  };
}

function failureFromCaughtError(error: unknown): CompositionFailure {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return {
      type: 'failure',
      result: {
        errors: error.errors.map(item => ({
          message: item instanceof Error ? item.message : String(item),
          source: 'composition',
        })),
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return failure(message);
}

/**
 * Park recognized Mesh and Connectors schema directives (such as Connectors
 * `@source` or Mesh `@transport`) onto the Query type via
 * `@extraSchemaDefinitionDirective` so Guild composition preserves them for
 * `liftExtraSchemaDefinitionDirectives` and finalization.
 *
 * Unrecognized schema directives remain on the schema node so Guild validates
 * and reports unknown directives instead of silently packing them.
 *
 * Subgraphs already emitted by `mesh-compose --subgraph` / `--subgraph-all` and
 * plain Federation subgraphs have no extra schema directives to pack and pass
 * through untouched (while still inferring fallback join URLs from packed extras
 * when Hive omits `url`).
 */
function prepareSubgraphDocument(
  document: DocumentNode,
  subgraphName: string,
  explicitUrl: string | undefined,
): { document: DocumentNode; url: string | undefined } {
  const extraDirectives: Record<string, Array<Record<string, unknown>>> = Object.create(null);
  let hasConnectLink = false;
  let hasApolloSource = false;
  let hasFederationLink = false;
  let hasMeshCoreLink = false;
  let inferredSourceUrl: string | undefined;
  let inferredTransportUrl: string | undefined;
  let queryTypeName = 'Query';
  const connectSourceLocalNames = new Set<string>();
  const meshSchemaDirectiveLocalNames = new Set<string>();
  const meshTransportLocalNames = new Set<string>();
  let hasSchemaTransportDefinition = false;
  let composeDirectiveLocalName = 'composeDirective';

  // First pass: resolve root query type name, @link aliases across all schema
  // blocks, and declared SCHEMA @transport definitions before deciding which
  // schema directives to pack.
  for (const def of document.definitions) {
    if (
      def.kind === Kind.DIRECTIVE_DEFINITION &&
      def.name.value === 'transport' &&
      def.locations.some(loc => loc.value === 'SCHEMA')
    ) {
      hasSchemaTransportDefinition = true;
      continue;
    }
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const op of def.operationTypes || []) {
      if (op.operation === 'query') {
        queryTypeName = op.type.name.value;
      }
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (!url) {
        continue;
      }
      if (url.startsWith(CONNECT_SPEC_PREFIX)) {
        hasConnectLink = true;
        const importedSource = findImportedLocalName(dir, '@source');
        if (importedSource) {
          connectSourceLocalNames.add(importedSource);
        }
        const namespacePrefix = getStringArg(dir, 'as') || 'connect';
        connectSourceLocalNames.add(`${namespacePrefix}__source`);
      } else if (url.startsWith(FEDERATION_SPEC_PREFIX)) {
        hasFederationLink = true;
        const importedCompose = findImportedLocalName(dir, '@composeDirective');
        if (importedCompose) {
          composeDirectiveLocalName = importedCompose;
        }
      } else if (isMeshSpecLinkUrl(url)) {
        if (url === MESH_CORE_SPEC_URL) {
          hasMeshCoreLink = true;
        }
        for (const imported of collectImportedDirectiveNames(dir)) {
          meshSchemaDirectiveLocalNames.add(imported);
        }
        const importedTransport = findImportedLocalName(dir, '@transport');
        if (importedTransport) {
          meshTransportLocalNames.add(importedTransport);
        }
      }
    }
  }

  let hasComposeExtra = false;
  const packedDirectives = new Set<ConstDirectiveNode>();

  for (const def of document.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (
        (dir.name.value === composeDirectiveLocalName || dir.name.value === 'composeDirective') &&
        getStringArg(dir, 'name') === '@extraSchemaDefinitionDirective'
      ) {
        hasComposeExtra = true;
        continue;
      }
      if (
        dir.name.value === 'link' ||
        dir.name.value === 'composeDirective' ||
        dir.name.value === composeDirectiveLocalName
      ) {
        continue;
      }

      const args = constDirectiveArgsToJs(dir);
      const isConnectSource =
        connectSourceLocalNames.has(dir.name.value) ||
        (dir.name.value === 'source' &&
          args.http != null &&
          typeof args.http === 'object' &&
          !Array.isArray(args.http));
      const isMeshTransport =
        meshTransportLocalNames.has(dir.name.value) ||
        (dir.name.value === 'transport' && hasSchemaTransportDefinition);
      const isRecognizedMeshSchemaDirective =
        isMeshTransport || meshSchemaDirectiveLocalNames.has(dir.name.value);

      if (!isConnectSource && !isRecognizedMeshSchemaDirective) {
        // Leave unrecognized schema directives in place so Guild validates them.
        continue;
      }

      packedDirectives.add(dir);
      const storageKey = isConnectSource
        ? 'source'
        : isMeshTransport
          ? 'transport'
          : dir.name.value;

      if (isConnectSource) {
        hasApolloSource = true;
        const http = args.http;
        if (http && typeof http === 'object' && !Array.isArray(http)) {
          const baseURL = (http as Record<string, unknown>).baseURL;
          if (!inferredSourceUrl && typeof baseURL === 'string' && baseURL.length > 0) {
            inferredSourceUrl = baseURL;
          }
        }
      } else if (isMeshTransport) {
        const location = args.location;
        if (!inferredTransportUrl && typeof location === 'string' && location.length > 0) {
          inferredTransportUrl = location;
        }
      }

      extraDirectives[storageKey] ||= [];
      extraDirectives[storageKey].push(args);
    }
  }

  // Prefer Connectors @source http.baseURL over @transport location regardless
  // of declaration order, matching Mesh Compose. A non-empty Hive URL wins.
  const inferredUrl =
    inferredSourceUrl ?? inferredTransportUrl ?? inferUrlFromPackedExtras(document, queryTypeName);
  const resolvedUrl = explicitUrl && explicitUrl.length > 0 ? explicitUrl : inferredUrl;
  if (packedDirectives.size === 0) {
    return { document, url: resolvedUrl };
  }

  if (hasConnectLink || hasApolloSource) {
    extraDirectives.meshComposeSubgraph = [{ name: subgraphName }];
  }

  const extraDirectiveNode: ConstDirectiveNode = {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'extraSchemaDefinitionDirective' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'directives' },
        value: astFromValueUntyped(extraDirectives) as ConstValueNode,
      },
    ],
  };

  let attachedToQuery = false;
  let addedMissingLinks = false;
  let hasExtraDirectiveDef = false;
  let hasDirectiveExtensionsScalar = false;

  for (const def of document.definitions) {
    if (
      def.kind === Kind.DIRECTIVE_DEFINITION &&
      def.name.value === 'extraSchemaDefinitionDirective'
    ) {
      hasExtraDirectiveDef = true;
    } else if (
      def.kind === Kind.SCALAR_TYPE_DEFINITION &&
      def.name.value === '_DirectiveExtensions'
    ) {
      hasDirectiveExtensionsScalar = true;
    }
  }

  const updatedDefinitions: DefinitionNode[] = document.definitions.map(def => {
    if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      let directives = (def.directives || [])
        .filter(dir => !packedDirectives.has(dir))
        .map(dir => {
          if (dir.name.value !== 'link') {
            return dir;
          }
          const url = getStringArg(dir, 'url');
          if (url?.startsWith(FEDERATION_SPEC_PREFIX)) {
            return ensureLinkImport(dir, '@composeDirective');
          }
          if (url === MESH_CORE_SPEC_URL) {
            return ensureLinkImport(dir, '@extraSchemaDefinitionDirective');
          }
          return dir;
        });

      if (!addedMissingLinks) {
        addedMissingLinks = true;
        if (!hasFederationLink) {
          directives = [
            ...directives,
            {
              kind: Kind.DIRECTIVE,
              name: { kind: Kind.NAME, value: 'link' },
              arguments: [
                stringArg('url', 'https://specs.apollo.dev/federation/v2.6'),
                listStringArg('import', ['@composeDirective']),
              ],
            },
          ];
        }
        if (!hasMeshCoreLink) {
          directives = [
            ...directives,
            {
              kind: Kind.DIRECTIVE,
              name: { kind: Kind.NAME, value: 'link' },
              arguments: [
                stringArg('url', MESH_CORE_SPEC_URL),
                listStringArg('import', ['@extraSchemaDefinitionDirective']),
              ],
            },
          ];
        }
        if (!hasComposeExtra) {
          directives = [
            ...directives,
            {
              kind: Kind.DIRECTIVE,
              name: { kind: Kind.NAME, value: composeDirectiveLocalName },
              arguments: [stringArg('name', '@extraSchemaDefinitionDirective')],
            },
          ];
        }
      }
      return { ...def, directives };
    }
    if (
      !attachedToQuery &&
      (def.kind === Kind.OBJECT_TYPE_DEFINITION || def.kind === Kind.OBJECT_TYPE_EXTENSION) &&
      def.name.value === queryTypeName
    ) {
      attachedToQuery = true;
      return {
        ...def,
        directives: [...(def.directives || []), extraDirectiveNode],
      } as ObjectTypeDefinitionNode | ObjectTypeExtensionNode;
    }
    return def;
  });

  if (!attachedToQuery) {
    updatedDefinitions.push({
      kind: Kind.OBJECT_TYPE_EXTENSION,
      name: { kind: Kind.NAME, value: queryTypeName },
      directives: [extraDirectiveNode],
    });
  }

  if (!hasExtraDirectiveDef || !hasDirectiveExtensionsScalar) {
    const supportDefs = parse(EXTRA_SCHEMA_DIRECTIVE_SUPPORT_SDL, { noLocation: true }).definitions;
    for (const def of supportDefs) {
      if (
        def.kind === Kind.SCALAR_TYPE_DEFINITION &&
        def.name.value === '_DirectiveExtensions' &&
        !hasDirectiveExtensionsScalar
      ) {
        updatedDefinitions.push(def);
      } else if (
        def.kind === Kind.DIRECTIVE_DEFINITION &&
        def.name.value === 'extraSchemaDefinitionDirective' &&
        !hasExtraDirectiveDef
      ) {
        updatedDefinitions.push(def);
      }
    }
  }

  return {
    document: { kind: Kind.DOCUMENT, definitions: updatedDefinitions },
    url: resolvedUrl,
  };
}

function inferUrlFromPackedExtras(
  document: DocumentNode,
  queryTypeName: string,
): string | undefined {
  for (const def of document.definitions) {
    if (
      (def.kind !== Kind.OBJECT_TYPE_DEFINITION && def.kind !== Kind.OBJECT_TYPE_EXTENSION) ||
      def.name.value !== queryTypeName
    ) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'extraSchemaDefinitionDirective') {
        continue;
      }
      const directivesArg = dir.arguments?.find(arg => arg.name.value === 'directives');
      if (!directivesArg) {
        continue;
      }
      const value = constValueToJs(directivesArg.value);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        continue;
      }
      const blob = value as Record<string, unknown>;
      const sources = Array.isArray(blob.source) ? blob.source : blob.source ? [blob.source] : [];
      for (const source of sources) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
          continue;
        }
        const http = (source as Record<string, unknown>).http;
        if (http && typeof http === 'object' && !Array.isArray(http)) {
          const baseURL = (http as Record<string, unknown>).baseURL;
          if (typeof baseURL === 'string' && baseURL.length > 0) {
            return baseURL;
          }
        }
      }
      const transports = Array.isArray(blob.transport)
        ? blob.transport
        : blob.transport
          ? [blob.transport]
          : [];
      for (const transport of transports) {
        if (!transport || typeof transport !== 'object' || Array.isArray(transport)) {
          continue;
        }
        const location = (transport as Record<string, unknown>).location;
        if (typeof location === 'string' && location.length > 0) {
          return location;
        }
      }
    }
  }
  return undefined;
}

function collectImportedDirectiveNames(linkDirective: ConstDirectiveNode): string[] {
  const importArg = linkDirective.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg) {
    return [];
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const names: string[] = [];
  for (const value of values) {
    if (value.kind === Kind.STRING && value.value.startsWith('@')) {
      names.push(value.value.slice(1));
    } else if (value.kind === Kind.OBJECT) {
      const asField = value.fields.find(f => f.name.value === 'as');
      const nameField = value.fields.find(f => f.name.value === 'name');
      const raw =
        asField?.value.kind === Kind.STRING
          ? asField.value.value
          : nameField?.value.kind === Kind.STRING
            ? nameField.value.value
            : undefined;
      if (raw?.startsWith('@')) {
        names.push(raw.slice(1));
      }
    }
  }
  return names;
}

function findImportedLocalName(
  linkDirective: ConstDirectiveNode,
  canonicalName: string,
): string | undefined {
  const importArg = linkDirective.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg) {
    return undefined;
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const bareCanonical = canonicalName.startsWith('@') ? canonicalName.slice(1) : canonicalName;
  for (const item of values) {
    if (item.kind === Kind.STRING && item.value === canonicalName) {
      return bareCanonical;
    }
    if (item.kind === Kind.OBJECT) {
      const nameField = item.fields.find(f => f.name.value === 'name');
      if (nameField?.value.kind !== Kind.STRING || nameField.value.value !== canonicalName) {
        continue;
      }
      const asField = item.fields.find(f => f.name.value === 'as');
      if (asField?.value.kind === Kind.STRING && asField.value.value.length > 0) {
        return asField.value.value.startsWith('@')
          ? asField.value.value.slice(1)
          : asField.value.value;
      }
      return bareCanonical;
    }
  }
  return undefined;
}

function ensureLinkImport(directive: ConstDirectiveNode, importName: string): ConstDirectiveNode {
  const importArg = directive.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg) {
    return {
      ...directive,
      arguments: [...(directive.arguments || []), listStringArg('import', [importName])],
    };
  }
  const existingValues =
    importArg.value.kind === Kind.LIST ? [...importArg.value.values] : [importArg.value];
  const alreadyPresent = existingValues.some(v => {
    if (v.kind === Kind.STRING) {
      return v.value === importName;
    }
    if (v.kind === Kind.OBJECT) {
      const nameField = v.fields.find(f => f.name.value === 'name');
      const asField = v.fields.find(f => f.name.value === 'as');
      return (
        (nameField?.value.kind === Kind.STRING && nameField.value.value === importName) ||
        (asField?.value.kind === Kind.STRING && asField.value.value === importName)
      );
    }
    return false;
  });
  if (alreadyPresent && importArg.value.kind === Kind.LIST) {
    return directive;
  }
  const nextValues = alreadyPresent
    ? existingValues
    : [...existingValues, { kind: Kind.STRING, value: importName } as const];
  return {
    ...directive,
    arguments: (directive.arguments || []).map(arg =>
      arg.name.value === 'import'
        ? {
            ...arg,
            value: { kind: Kind.LIST, values: nextValues },
          }
        : arg,
    ),
  };
}

/**
 * Derive the public API SDL expected by Hive Console from a finalized Mesh
 * supergraph SDL, stripping Federation supergraph directives as well as any
 * Mesh-internal directive definitions and unused companion scalars while
 * preserving public executable directives.
 */
export function extractPublicSdl(supergraphSdl: string): string {
  const supergraphDoc = parse(supergraphSdl, { noLocation: true });
  const meshDirectiveNames = collectMeshAndNonApolloSpecDirectives(supergraphDoc);
  let publicDoc = transformSupergraphToPublicSchema(supergraphDoc);

  if (meshDirectiveNames.size > 0) {
    publicDoc = visit(publicDoc, {
      DirectiveDefinition(node) {
        if (!meshDirectiveNames.has(node.name.value)) {
          return undefined;
        }
        // Keep executable directive definitions (for example `directive @transport on FIELD`)
        // even when the supergraph also carries Mesh `@join__directive(name: "transport", ...)`.
        if (node.locations.some(loc => EXECUTABLE_DIRECTIVE_LOCATIONS.has(loc.value))) {
          return undefined;
        }
        return null;
      },
      Directive(node) {
        if (meshDirectiveNames.has(node.name.value)) {
          return null;
        }
        return undefined;
      },
    });
  }

  publicDoc = pruneUnreferencedMeshCompanionTypes(publicDoc);
  return print(publicDoc).trim();
}

function collectMeshAndNonApolloSpecDirectives(document: DocumentNode): Set<string> {
  const names = new Set<string>();
  let hasMeshTransportMetadata = false;
  for (const def of document.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value === 'join__directive' && getStringArg(dir, 'name') === 'transport') {
        hasMeshTransportMetadata = true;
        continue;
      }
      if (dir.name.value === 'transport') {
        hasMeshTransportMetadata = true;
        continue;
      }
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (!url) {
        continue;
      }
      if (!isMeshSpecLinkUrl(url) && !url.startsWith(FEDERATION_LOOKUP_SPEC_PREFIX)) {
        continue;
      }
      for (const name of collectImportedDirectiveNames(dir)) {
        names.add(name);
      }
    }
  }
  if (hasMeshTransportMetadata) {
    names.add('transport');
  }
  return names;
}

function pruneUnreferencedMeshCompanionTypes(document: DocumentNode): DocumentNode {
  const referenced = new Set<string>();
  visit(document, {
    ScalarTypeDefinition: {
      enter(node) {
        if (MESH_PUBLIC_COMPANION_TYPES.has(node.name.value)) {
          return false;
        }
        return undefined;
      },
    },
    EnumTypeDefinition: {
      enter(node) {
        if (MESH_PUBLIC_COMPANION_TYPES.has(node.name.value)) {
          return false;
        }
        return undefined;
      },
    },
    NamedType(node) {
      referenced.add(node.name.value);
    },
  });

  return {
    ...document,
    definitions: document.definitions.filter(def => {
      if (
        (def.kind === Kind.SCALAR_TYPE_DEFINITION || def.kind === Kind.ENUM_TYPE_DEFINITION) &&
        MESH_PUBLIC_COMPANION_TYPES.has(def.name.value) &&
        !referenced.has(def.name.value)
      ) {
        return false;
      }
      return true;
    }),
  };
}

function stringArg(name: string, value: string): ConstArgumentNode {
  return {
    kind: Kind.ARGUMENT,
    name: { kind: Kind.NAME, value: name },
    value: { kind: Kind.STRING, value },
  };
}

function listStringArg(name: string, values: string[]): ConstArgumentNode {
  return {
    kind: Kind.ARGUMENT,
    name: { kind: Kind.NAME, value: name },
    value: {
      kind: Kind.LIST,
      values: values.map(value => ({ kind: Kind.STRING, value })),
    },
  };
}

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  return arg?.value.kind === Kind.STRING ? arg.value.value : undefined;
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
