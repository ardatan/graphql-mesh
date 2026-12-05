import type {
  ConstDirectiveNode,
  ConstValueNode,
  DirectiveDefinitionNode,
  DocumentNode,
  TypeNode,
} from 'graphql';
import { GraphQLError, Kind, parse, print, visit } from 'graphql';
import { composeAnnotatedSubgraphs } from '@graphql-mesh/fusion-composition';
import { isMeshSpecLinkUrl } from '@graphql-mesh/utils';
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
const FEDERATION_LOOKUP_SPEC_PREFIX = 'https://graphql.github.io/graphql-federation-spec/';

const MESH_PUBLIC_COMPANION_TYPES = new Set([
  'TransportOptions',
  'ThriftMessageType',
  'SqlKind',
  'FieldSelectionMap',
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

    let resolvedUrl: string | undefined;
    try {
      resolvedUrl = entry.url && entry.url.length > 0 ? entry.url : inferFallbackJoinUrl(document);
    } catch (error) {
      return failureFromCaughtError(error);
    }

    serviceDefinitions.push({
      name: entry.name,
      typeDefs: document,
      url: resolvedUrl,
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
          source: classifyErrorSource(error),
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

function classifyErrorSource(error: unknown): CompositionError['source'] {
  if (error instanceof GraphQLError) {
    const code = error.extensions?.code;
    if (typeof code === 'string' && code !== 'INVALID_GRAPHQL') {
      return 'composition';
    }
    return 'graphql';
  }
  return 'composition';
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
          source: classifyErrorSource(item),
        })),
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return failure(message, classifyErrorSource(error));
}

/**
 * Infer a fallback `@join__graph(url:)` when Hive omits `url` (`null` / `undefined`),
 * preferring linked Connectors `@source(http: { baseURL })` over unlinked `@source`
 * fallback and `@transport(location:)` regardless of declaration order. A non-empty
 * Hive `url` always takes precedence.
 */
function inferFallbackJoinUrl(document: DocumentNode): string | undefined {
  const connectSourceLocalNames = new Set<string>();
  const meshTransportLocalNames = new Set<string>();
  let connectSourceWasAliased = false;
  let sourceDefNode: DirectiveDefinitionNode | undefined;
  let hasSchemaTransportDefinition = false;

  for (const def of document.definitions) {
    if (def.kind === Kind.DIRECTIVE_DEFINITION) {
      if (def.name.value === 'source') {
        sourceDefNode = def;
      } else if (
        def.name.value === 'transport' &&
        def.locations.some(loc => loc.value === 'SCHEMA')
      ) {
        hasSchemaTransportDefinition = true;
      }
      continue;
    }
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
      if (url.startsWith(CONNECT_SPEC_PREFIX)) {
        const importedSource = findImportedLocalName(dir, '@source');
        if (importedSource) {
          connectSourceLocalNames.add(importedSource);
          if (importedSource !== 'source') {
            connectSourceWasAliased = true;
          }
        }
        const namespacePrefix = getStringArg(dir, 'as') || 'connect';
        connectSourceLocalNames.add(`${namespacePrefix}__source`);
      } else if (isMeshSpecLinkUrl(url)) {
        const importedTransport = findImportedLocalName(dir, '@transport');
        if (importedTransport) {
          meshTransportLocalNames.add(importedTransport);
        }
      }
    }
  }

  let linkedSourceUrl: string | undefined;
  let fallbackSourceUrl: string | undefined;
  let linkedTransportUrl: string | undefined;
  let fallbackTransportUrl: string | undefined;

  for (const def of document.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      const args = constDirectiveArgsToJs(dir);
      const isLinkedConnectSource = connectSourceLocalNames.has(dir.name.value);
      const isFallbackConnectSource =
        !isLinkedConnectSource &&
        !connectSourceWasAliased &&
        dir.name.value === 'source' &&
        isUnlinkedConnectSourceApplication(args, sourceDefNode);
      if (isLinkedConnectSource || isFallbackConnectSource) {
        const http = args.http;
        if (http && typeof http === 'object' && !Array.isArray(http)) {
          const baseURL = (http as Record<string, unknown>).baseURL;
          if (typeof baseURL === 'string' && baseURL.length > 0) {
            if (isLinkedConnectSource && !linkedSourceUrl) {
              linkedSourceUrl = baseURL;
            } else if (isFallbackConnectSource && !fallbackSourceUrl) {
              fallbackSourceUrl = baseURL;
            }
          }
        }
        continue;
      }
      const isLinkedTransport = meshTransportLocalNames.has(dir.name.value);
      const isFallbackTransport =
        !isLinkedTransport && dir.name.value === 'transport' && hasSchemaTransportDefinition;
      if (isLinkedTransport || isFallbackTransport) {
        const location = args.location;
        if (typeof location === 'string' && location.length > 0) {
          if (isLinkedTransport && !linkedTransportUrl) {
            linkedTransportUrl = location;
          } else if (isFallbackTransport && !fallbackTransportUrl) {
            fallbackTransportUrl = location;
          }
        }
      }
    }
  }

  return linkedSourceUrl ?? fallbackSourceUrl ?? linkedTransportUrl ?? fallbackTransportUrl;
}

function getNamedTypeName(typeNode: TypeNode): string {
  let current = typeNode;
  while (current.kind === Kind.NON_NULL_TYPE || current.kind === Kind.LIST_TYPE) {
    current = current.type;
  }
  return current.name.value;
}

function isUnlinkedConnectSourceApplication(
  args: Record<string, unknown>,
  defNode: DirectiveDefinitionNode | undefined,
): boolean {
  const http = args.http;
  if (http == null || typeof http !== 'object' || Array.isArray(http)) {
    return false;
  }
  if (
    typeof args.name !== 'string' ||
    typeof (http as Record<string, unknown>).baseURL !== 'string'
  ) {
    return false;
  }
  if (!defNode) {
    return true;
  }
  if (!defNode.locations.some(loc => loc.value === 'SCHEMA')) {
    return false;
  }
  const nameArg = defNode.arguments?.find(arg => arg.name.value === 'name');
  const httpArg = defNode.arguments?.find(arg => arg.name.value === 'http');
  if (!nameArg || !httpArg) {
    return false;
  }
  const httpTypeName = getNamedTypeName(httpArg.type);
  return (
    getNamedTypeName(nameArg.type) === 'String' &&
    (httpTypeName === 'SourceHTTP' || httpTypeName === 'ObjMap')
  );
}

/**
 * Derive the public API SDL expected by Hive Console from a finalized Mesh
 * supergraph SDL, stripping Federation supergraph directives as well as any
 * Mesh-internal directive definitions and unused companion scalars while
 * preserving public non-SCHEMA directives and their applications.
 */
export function extractPublicSdl(supergraphSdl: string): string {
  const supergraphDoc = parse(supergraphSdl, { noLocation: true });
  const { meshDirectiveNames, meshTransportLocalNames } =
    collectMeshAndNonApolloSpecDirectives(supergraphDoc);
  let publicDoc = transformSupergraphToPublicSchema(supergraphDoc);

  if (meshDirectiveNames.size > 0) {
    // Mesh's own `@transport` is SCHEMA-only, so a definition matching its local
    // name (default `transport` or an aliased import) that targets non-SCHEMA
    // locations (for example `on FIELD` or `on FIELD_DEFINITION`) is a public user
    // directive: keep its definition and applications. Every other Mesh directive
    // (for example `@httpOperation`) is an internal execution mapping and is always
    // stripped, whatever locations it targets.
    const preservedPublicDirectives = new Set<string>();
    for (const def of publicDoc.definitions) {
      if (
        def.kind === Kind.DIRECTIVE_DEFINITION &&
        meshTransportLocalNames.has(def.name.value) &&
        def.locations.some(loc => loc.value !== 'SCHEMA')
      ) {
        preservedPublicDirectives.add(def.name.value);
      }
    }

    publicDoc = visit(publicDoc, {
      DirectiveDefinition(node) {
        if (!meshDirectiveNames.has(node.name.value)) {
          return undefined;
        }
        if (preservedPublicDirectives.has(node.name.value)) {
          return undefined;
        }
        return null;
      },
      Directive(node) {
        if (!meshDirectiveNames.has(node.name.value)) {
          return undefined;
        }
        if (preservedPublicDirectives.has(node.name.value)) {
          return undefined;
        }
        return null;
      },
    });
  }

  publicDoc = pruneUnreferencedMeshCompanionTypes(publicDoc);
  return print(publicDoc).trim();
}

function collectMeshAndNonApolloSpecDirectives(document: DocumentNode): {
  meshDirectiveNames: Set<string>;
  meshTransportLocalNames: Set<string>;
} {
  const meshDirectiveNames = new Set<string>();
  const meshTransportLocalNames = new Set<string>();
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
      const isMeshLink = isMeshSpecLinkUrl(url);
      if (!isMeshLink && !url.startsWith(FEDERATION_LOOKUP_SPEC_PREFIX)) {
        continue;
      }
      for (const name of collectImportedDirectiveNames(dir)) {
        meshDirectiveNames.add(name);
      }
      if (isMeshLink) {
        for (const localName of collectImportedLocalNamesFor(dir, '@transport')) {
          meshTransportLocalNames.add(localName);
        }
      }
    }
  }
  if (hasMeshTransportMetadata) {
    meshDirectiveNames.add('transport');
    meshTransportLocalNames.add('transport');
  }
  return { meshDirectiveNames, meshTransportLocalNames };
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

function collectImportedLocalNamesFor(
  linkDirective: ConstDirectiveNode,
  canonicalName: string,
): string[] {
  const importArg = linkDirective.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg) {
    return [];
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const bareCanonical = canonicalName.startsWith('@') ? canonicalName.slice(1) : canonicalName;
  const localNames: string[] = [];
  for (const item of values) {
    if (item.kind === Kind.STRING && item.value === canonicalName) {
      localNames.push(bareCanonical);
    } else if (item.kind === Kind.OBJECT) {
      const nameField = item.fields.find(f => f.name.value === 'name');
      if (nameField?.value.kind !== Kind.STRING || nameField.value.value !== canonicalName) {
        continue;
      }
      const asField = item.fields.find(f => f.name.value === 'as');
      if (asField?.value.kind === Kind.STRING && asField.value.value.length > 0) {
        localNames.push(
          asField.value.value.startsWith('@') ? asField.value.value.slice(1) : asField.value.value,
        );
      } else {
        localNames.push(bareCanonical);
      }
    }
  }
  return localNames;
}

function findImportedLocalName(
  linkDirective: ConstDirectiveNode,
  canonicalName: string,
): string | undefined {
  return collectImportedLocalNamesFor(linkDirective, canonicalName)[0];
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
