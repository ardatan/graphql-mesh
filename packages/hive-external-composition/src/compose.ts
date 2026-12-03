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
      return failure(`Failed to parse SDL for subgraph "${entry.name}": ${message}`);
    }

    const prepared = prepareSubgraphDocument(document, entry.name, entry.url ?? undefined);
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

function failure(message: string): CompositionFailure {
  return {
    type: 'failure',
    result: {
      errors: [{ message, source: 'composition' }],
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
 * Park custom schema directives (such as Connectors `@source` or Mesh `@transport`)
 * onto the Query type via `@extraSchemaDefinitionDirective` so Guild composition
 * preserves them for `liftExtraSchemaDefinitionDirectives` and finalization.
 *
 * Subgraphs already emitted by `mesh-compose --subgraph` / `--subgraph-all` and
 * plain Federation subgraphs have no extra schema directives and pass through untouched.
 */
function prepareSubgraphDocument(
  document: DocumentNode,
  subgraphName: string,
  explicitUrl: string | undefined,
): { document: DocumentNode; url: string | undefined } {
  const extraDirectives: Record<string, Array<Record<string, unknown>>> = {};
  let hasConnectLink = false;
  let hasApolloSource = false;
  let inferredUrl: string | undefined;
  let queryTypeName = 'Query';

  for (const def of document.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const op of def.operationTypes || []) {
      if (op.operation === 'query') {
        queryTypeName = op.type.name.value;
      }
    }
    for (const dir of def.directives || []) {
      if (dir.name.value === 'link') {
        const url = getStringArg(dir, 'url');
        if (url?.startsWith(CONNECT_SPEC_PREFIX)) {
          hasConnectLink = true;
        }
        continue;
      }
      if (dir.name.value === 'composeDirective') {
        continue;
      }
      const args = constDirectiveArgsToJs(dir);
      if (dir.name.value === 'source') {
        const http = args.http;
        if (http && typeof http === 'object' && !Array.isArray(http)) {
          hasApolloSource = true;
          const baseURL = (http as Record<string, unknown>).baseURL;
          if (!inferredUrl && typeof baseURL === 'string' && baseURL.length > 0) {
            inferredUrl = baseURL;
          }
        }
      } else if (dir.name.value === 'transport') {
        const location = args.location;
        if (!inferredUrl && typeof location === 'string' && location.length > 0) {
          inferredUrl = location;
        }
      }
      extraDirectives[dir.name.value] ||= [];
      extraDirectives[dir.name.value].push(args);
    }
  }

  const resolvedUrl = explicitUrl && explicitUrl.length > 0 ? explicitUrl : inferredUrl;
  if (Object.keys(extraDirectives).length === 0) {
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
  let schemaLinksUpdated = false;
  let hasExtraDirectiveDef = false;
  let hasDirectiveExtensionsScalar = false;
  let hasFederationLink = false;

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
    } else if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      for (const dir of def.directives || []) {
        if (
          dir.name.value === 'link' &&
          getStringArg(dir, 'url')?.startsWith(FEDERATION_SPEC_PREFIX)
        ) {
          hasFederationLink = true;
        }
      }
    }
  }

  const updatedDefinitions: DefinitionNode[] = document.definitions.map(def => {
    if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      let directives = (def.directives || []).filter(
        dir => dir.name.value === 'link' || dir.name.value === 'composeDirective',
      );
      if (!schemaLinksUpdated) {
        schemaLinksUpdated = true;
        directives = ensureExtraSchemaDirectiveLinks(directives, {
          addFederationLink: !hasFederationLink,
        });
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

function ensureExtraSchemaDirectiveLinks(
  directives: readonly ConstDirectiveNode[],
  opts: { addFederationLink: boolean },
): ConstDirectiveNode[] {
  const next = [...directives];

  const fedIndex = next.findIndex(
    dir =>
      dir.name.value === 'link' && getStringArg(dir, 'url')?.startsWith(FEDERATION_SPEC_PREFIX),
  );
  if (fedIndex >= 0) {
    next[fedIndex] = ensureLinkImport(next[fedIndex], '@composeDirective');
  } else if (opts.addFederationLink) {
    next.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        stringArg('url', 'https://specs.apollo.dev/federation/v2.6'),
        listStringArg('import', ['@composeDirective']),
      ],
    });
  }

  const meshCoreIndex = next.findIndex(
    dir => dir.name.value === 'link' && getStringArg(dir, 'url') === MESH_CORE_SPEC_URL,
  );
  if (meshCoreIndex >= 0) {
    next[meshCoreIndex] = ensureLinkImport(next[meshCoreIndex], '@extraSchemaDefinitionDirective');
  } else {
    next.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        stringArg('url', MESH_CORE_SPEC_URL),
        listStringArg('import', ['@extraSchemaDefinitionDirective']),
      ],
    });
  }

  const hasComposeExtra = next.some(
    dir =>
      dir.name.value === 'composeDirective' &&
      getStringArg(dir, 'name') === '@extraSchemaDefinitionDirective',
  );
  if (!hasComposeExtra) {
    next.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'composeDirective' },
      arguments: [stringArg('name', '@extraSchemaDefinitionDirective')],
    });
  }

  return next;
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
 * Mesh-internal directive definitions and unused companion scalars.
 */
export function extractPublicSdl(supergraphSdl: string): string {
  const supergraphDoc = parse(supergraphSdl, { noLocation: true });
  const meshDirectiveNames = collectMeshAndNonApolloSpecDirectives(supergraphDoc);
  let publicDoc = transformSupergraphToPublicSchema(supergraphDoc);

  if (meshDirectiveNames.size > 0) {
    publicDoc = visit(publicDoc, {
      DirectiveDefinition(node) {
        if (meshDirectiveNames.has(node.name.value)) {
          return null;
        }
        return undefined;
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
  const names = new Set<string>(['transport', 'extraSchemaDefinitionDirective']);
  for (const def of document.definitions) {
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
      if (!isMeshSpecLinkUrl(url) && !url.startsWith(FEDERATION_LOOKUP_SPEC_PREFIX)) {
        continue;
      }
      const importArg = dir.arguments?.find(arg => arg.name.value === 'import');
      if (!importArg) {
        continue;
      }
      const values =
        importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
      for (const value of values) {
        if (value.kind === Kind.STRING && value.value.startsWith('@')) {
          names.add(value.value.slice(1));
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
            names.add(raw.slice(1));
          }
        }
      }
    }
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
  const out: Record<string, unknown> = {};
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
      const obj: Record<string, unknown> = {};
      for (const field of value.fields) {
        obj[field.name.value] = constValueToJs(field.value);
      }
      return obj;
    }
    default:
      return undefined;
  }
}
