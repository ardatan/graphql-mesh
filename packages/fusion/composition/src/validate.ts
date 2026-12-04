import {
  buildASTSchema,
  buildSchema,
  GraphQLError,
  isEnumType,
  isInterfaceType,
  isObjectType,
  Kind,
  parse,
  visit,
  type ASTNode,
  type ConstDirectiveNode,
  type ConstValueNode,
  type DefinitionNode,
  type DirectiveDefinitionNode,
  type DocumentNode,
  type FieldDefinitionNode,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
} from 'graphql';
import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import {
  assertSupportedMeshSpec,
  MESH_SUPPORTED_SPEC_VERSIONS,
  meshSpecUrl,
  parseMeshSpecUrl,
  validateTransportArgs,
  type MeshSpecLinkArgs,
} from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { suggestionList } from './suggestionList/index.js';
import { validateFederationLookupDirectives } from './validate-federation-lookup.js';

const REMOVED_PACKED_DIRECTIVE_NAME = 'extraSchemaDefinitionDirective';
const MESH_PUBSUB_USAGE_NAMES = new Set(['pubsubOperation', 'pubsubPublish']);
const FEDERATION_LOOKUP_DIRECTIVE_NAMES = new Set(['lookup', 'is', 'internal']);
const RESOLVE_TO_INTERPOLATION_ROOTS = new Set(['root', 'args', 'context', 'env', 'info']);
const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info';
const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;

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

/**
 * Shared pre-composition validation for annotated subgraphs used by both
 * Mesh compose and Hive external composition before federation composition
 * or join-directive rewriting runs.
 *
 * Checks:
 * - Removed packed `@extraSchemaDefinitionDirective` inputs (throws with
 *   `REMOVED_PACKED_SCHEMA_DIRECTIVE`)
 * - Mesh `@link` spec URLs and supported versions
 * - PubSub directives (`@pubsubOperation`, `@pubsubPublish`) imported from
 *   `pubsub/v0.1` rather than `core/v0.1`, and requiring a `pubsub` `@link`
 * - Mesh `@transport` SCHEMA-only placement (without rejecting user-defined
 *   non-SCHEMA `@transport` directives)
 * - Mesh `@hoist(pathConfig:)` array shape
 * - Federation Spec draft `@lookup`, `@is`, and `@internal` rules
 */
export function validateAnnotatedSubgraphs(
  annotatedSubgraphs: ServiceDefinition[],
): GraphQLError[] {
  const errors: GraphQLError[] = [];

  for (const subgraph of annotatedSubgraphs) {
    const doc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    assertNoPackedSchemaDirectives(subgraph.name, doc);
    validateMeshDirectivesOnDocument(subgraph.name, doc, errors);
    validateFederationLookupOnDocument(doc, errors);
  }

  return errors;
}

function validateMeshDirectivesOnDocument(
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

function validateFederationLookupOnDocument(doc: DocumentNode, errors: GraphQLError[]): void {
  if (!documentHasFederationLookupDirectiveApplications(doc)) {
    return;
  }
  const normalizedDoc = promoteOrphanTypeExtensions(doc);
  let schema;
  try {
    schema = buildASTSchema(normalizedDoc, {
      assumeValidSDL: true,
      assumeValid: true,
    });
  } catch {
    // Let federation composition report invalid GraphQL SDL errors natively.
    return;
  }
  for (const error of validateFederationLookupDirectives(schema)) {
    errors.push(withCompositionErrorCode(error, 'INVALID_FEDERATION_LOOKUP'));
  }
}

function documentHasFederationLookupDirectiveApplications(doc: DocumentNode): boolean {
  let found = false;
  visit(doc, {
    Directive(node) {
      if (FEDERATION_LOOKUP_DIRECTIVE_NAMES.has(node.name.value)) {
        found = true;
      }
    },
  });
  return found;
}

/**
 * Promote orphan `extend type` / `extend interface` blocks (common in Federation
 * subgraphs such as `extend type Query`) into definitions so `buildASTSchema`
 * includes them when validating `@lookup` / `@is` / `@internal`.
 */
function promoteOrphanTypeExtensions(doc: DocumentNode): DocumentNode {
  const definedNames = new Set<string>();
  for (const def of doc.definitions) {
    if (
      def.kind === Kind.OBJECT_TYPE_DEFINITION ||
      def.kind === Kind.INTERFACE_TYPE_DEFINITION ||
      def.kind === Kind.UNION_TYPE_DEFINITION ||
      def.kind === Kind.ENUM_TYPE_DEFINITION ||
      def.kind === Kind.SCALAR_TYPE_DEFINITION ||
      def.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION
    ) {
      definedNames.add(def.name.value);
    }
  }

  let changed = false;
  const promoted = new Set<string>();
  const definitions: DefinitionNode[] = doc.definitions.map(def => {
    if (
      def.kind === Kind.OBJECT_TYPE_EXTENSION &&
      !definedNames.has(def.name.value) &&
      !promoted.has(def.name.value)
    ) {
      promoted.add(def.name.value);
      changed = true;
      return {
        ...def,
        kind: Kind.OBJECT_TYPE_DEFINITION,
      };
    }
    if (
      def.kind === Kind.INTERFACE_TYPE_EXTENSION &&
      !definedNames.has(def.name.value) &&
      !promoted.has(def.name.value)
    ) {
      promoted.add(def.name.value);
      changed = true;
      return {
        ...def,
        kind: Kind.INTERFACE_TYPE_DEFINITION,
      };
    }
    return def;
  });

  return changed ? { kind: Kind.DOCUMENT, definitions } : doc;
}

type MergeLike = {
  subgraph?: string;
  /** join__Graph enum values when carried as `@join__directive(graphs:)` */
  graphs?: string[];
  keyField?: string;
  keyArg?: string;
  key?: string[];
  argsExpr?: string;
};

type ResolveToLike = {
  sourceName?: string;
  sourceTypeName?: string;
  sourceFieldName?: string;
  sourceArgs?: Record<string, unknown>;
  additionalArgs?: Record<string, unknown>;
  keyField?: string;
  keysArg?: string;
  valueKeyField?: string;
  /** PubSub / webhook subscription wiring - no subgraph sourceName required. */
  pubsubTopic?: string;
};

/**
 * Compose-time DX checks so bad `@merge` / `@resolveTo` fail before Gateway
 * runtime. Understands both native Mesh apps and finalized
 * `@join__directive(name: "merge")` (graphs: owns subgraph).
 */
export function validateSupergraphSdl(
  supergraphSdl: string,
  subgraphs: ServiceDefinition[],
): GraphQLError[] {
  const schema = buildSchema(supergraphSdl, {
    assumeValid: true,
    assumeValidSDL: true,
    noLocation: true,
  });
  const graphEnumToName = readJoinGraphEnumToName(schema);
  const errors: GraphQLError[] = [];
  // Federation Spec draft `@lookup` / `@is` / `@internal` when still native on the SG.
  // Join-rewritten apps are validated earlier on annotated subgraphs during compose.
  // Gate on the parsed schema (not raw SDL) so whitespace variants like `@ is` still run.
  if (schemaHasFederationLookupDirectives(schema)) {
    for (const error of validateFederationLookupDirectives(schema)) {
      errors.push(withCompositionErrorCode(error, 'INVALID_FEDERATION_LOOKUP'));
    }
  }
  const typeMap = schema.getTypeMap();
  for (const typeName in typeMap) {
    const type = typeMap[typeName];
    if (!type || typeName.startsWith('__')) {
      continue;
    }

    const typeDirectives = getDirectiveExtensions(type, schema);
    validateMergeDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      mergeDirectives: collectMergeLike(typeDirectives),
      subgraphs,
      graphEnumToName,
      astNode: type.astNode,
    });
    validateResolveToDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      resolveToDirectives: collectResolveToLike(typeDirectives),
      subgraphs,
      astNode: type.astNode,
    });

    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }

    const fields = (type as GraphQLObjectType | GraphQLInterfaceType).getFields();
    for (const fieldName in fields) {
      const field = fields[fieldName] as GraphQLField<unknown, unknown>;
      const fieldDirectives = getDirectiveExtensions(field, schema);
      validateMergeDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        mergeDirectives: collectMergeLike(fieldDirectives),
        subgraphs,
        graphEnumToName,
        astNode: field.astNode,
        field,
      });
      validateResolveToDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        resolveToDirectives: collectResolveToLike(fieldDirectives),
        subgraphs,
        astNode: field.astNode,
      });
    }
  }

  return errors;
}

function withCompositionErrorCode(error: GraphQLError, code: string): GraphQLError {
  if (typeof error.extensions?.code === 'string') {
    return error;
  }
  return new GraphQLError(error.message, {
    nodes: error.nodes,
    extensions: {
      ...error.extensions,
      code,
    },
  });
}

function collectResolveToLike(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): ResolveToLike[] {
  const out: ResolveToLike[] = [];
  for (const d of directives?.resolveTo || []) {
    out.push(d as ResolveToLike);
  }
  // Finalized Mesh Compose: `@join__directive(name: "resolveTo", args:)`
  for (const d of directives?.join__directive || []) {
    if (d?.name === 'resolveTo') {
      const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
      out.push({
        sourceName: typeof args.sourceName === 'string' ? args.sourceName : undefined,
        sourceTypeName: typeof args.sourceTypeName === 'string' ? args.sourceTypeName : undefined,
        sourceFieldName:
          typeof args.sourceFieldName === 'string' ? args.sourceFieldName : undefined,
        sourceArgs:
          args.sourceArgs && typeof args.sourceArgs === 'object'
            ? (args.sourceArgs as Record<string, unknown>)
            : undefined,
        additionalArgs:
          args.additionalArgs && typeof args.additionalArgs === 'object'
            ? (args.additionalArgs as Record<string, unknown>)
            : undefined,
        keyField: typeof args.keyField === 'string' ? args.keyField : undefined,
        keysArg: typeof args.keysArg === 'string' ? args.keysArg : undefined,
        valueKeyField: typeof args.valueKeyField === 'string' ? args.valueKeyField : undefined,
        pubsubTopic: typeof args.pubsubTopic === 'string' ? args.pubsubTopic : undefined,
      });
    }
  }
  return out;
}

function collectMergeLike(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): MergeLike[] {
  const out: MergeLike[] = [];
  for (const d of directives?.merge || []) {
    out.push(d as MergeLike);
  }
  // Finalized Mesh Compose: `@join__directive(name: "merge", graphs:, args:)`
  for (const d of directives?.join__directive || []) {
    if (d?.name === 'merge') {
      const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
      out.push({
        graphs: Array.isArray(d.graphs) ? (d.graphs as string[]) : undefined,
        subgraph: typeof args.subgraph === 'string' ? args.subgraph : undefined,
        keyField: typeof args.keyField === 'string' ? args.keyField : undefined,
        keyArg: typeof args.keyArg === 'string' ? args.keyArg : undefined,
        key: Array.isArray(args.key) ? (args.key as string[]) : undefined,
        argsExpr: typeof args.argsExpr === 'string' ? args.argsExpr : undefined,
      });
    }
  }
  return out;
}

function validateMergeDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  mergeDirectives: MergeLike[];
  subgraphs: ServiceDefinition[];
  graphEnumToName: Map<string, string>;
  astNode?: ASTNode | null;
  field?: GraphQLField<unknown, unknown>;
}) {
  const { errors, locationLabel, mergeDirectives, subgraphs, graphEnumToName, astNode, field } =
    opts;
  for (const mergeDirective of mergeDirectives) {
    const subgraphNames = resolveMergeSubgraphNames(mergeDirective, graphEnumToName);
    if (subgraphNames.length === 0) {
      errors.push(
        new GraphQLError(
          `Expected @merge on ${locationLabel} to name a subgraph (subgraph: or join__directive graphs:)`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    for (const subgraphName of subgraphNames) {
      const subgraph = subgraphs.find(s => s.name === subgraphName);
      if (!subgraph) {
        errors.push(
          new GraphQLError(
            `@merge on ${locationLabel} references unknown subgraph ${subgraphName}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      // When merge is on a Query field, keyArg should exist on that field if set.
      if (field && mergeDirective.keyArg) {
        const argNames = field.args.map(a => a.name);
        if (!argNames.includes(mergeDirective.keyArg)) {
          const suggestions = suggestionList(mergeDirective.keyArg, argNames);
          const suggestionStr = suggestions.length
            ? ` Did you mean "${suggestions.join(' or ')}"?`
            : '';
          errors.push(
            new GraphQLError(
              `@merge on ${locationLabel} references unknown argument ${mergeDirective.keyArg}${suggestionStr}`,
              {
                nodes: astNode || undefined,
                extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
              },
            ),
          );
        }
      }
    }
  }
}

function resolveMergeSubgraphNames(
  mergeDirective: MergeLike,
  graphEnumToName: Map<string, string>,
): string[] {
  if (typeof mergeDirective.subgraph === 'string' && mergeDirective.subgraph) {
    return [mergeDirective.subgraph];
  }
  if (!mergeDirective.graphs?.length) {
    return [];
  }
  return mergeDirective.graphs.map(g => graphEnumToName.get(g) || g);
}

function validateResolveToDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  resolveToDirectives: ResolveToLike[];
  subgraphs: ServiceDefinition[];
  astNode?: ASTNode | null;
}) {
  const { errors, locationLabel, resolveToDirectives, subgraphs, astNode } = opts;
  for (const resolveToDirective of resolveToDirectives) {
    const subgraphName = resolveToDirective.sourceName;
    // `@resolveTo(pubsubTopic:)` is valid Mesh subscription wiring (no subgraph target).
    if (!subgraphName && resolveToDirective.pubsubTopic) {
      continue;
    }
    const subgraph = subgraphs.find(s => s.name === subgraphName);
    if (!subgraphName) {
      errors.push(
        new GraphQLError(`Expected @resolveTo on ${locationLabel} to have a sourceName argument`, {
          nodes: astNode ?? undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        }),
      );
      continue;
    }
    if (!subgraph) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} references unknown subgraph ${subgraphName}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    validateResolveToShape(resolveToDirective, locationLabel, errors, astNode);
    if (resolveToDirective.sourceFieldName && resolveToDirective.sourceTypeName) {
      const subgraphDoc =
        typeof subgraph.typeDefs === 'string'
          ? parse(subgraph.typeDefs, { noLocation: true })
          : subgraph.typeDefs;
      const typeDefs = subgraphDoc.definitions.filter(
        def => 'name' in def && def.name?.value === resolveToDirective.sourceTypeName,
      );
      if (typeDefs.length === 0) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} references unknown type ${resolveToDirective.sourceTypeName} in subgraph ${subgraphName}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      // `__typename` is a virtual resolve target used by encapsulate - skip field lookup.
      if (resolveToDirective.sourceFieldName === '__typename') {
        continue;
      }
      const fields: FieldDefinitionNode[] = [];
      for (const typeDef of typeDefs) {
        if ('fields' in typeDef && typeDef.fields) {
          for (const field of typeDef.fields) {
            if (field.kind === Kind.FIELD_DEFINITION) {
              fields.push(field);
            }
          }
        }
      }
      const fieldName = resolveToDirective.sourceFieldName;
      const fieldDef = fields.find(f => f.name.value === fieldName);
      if (!fieldDef) {
        const suggestions = suggestionList(
          fieldName,
          fields.map(f => f.name.value),
        );
        const suggestionStr = suggestions.length
          ? ` Did you mean "${suggestions.join(' or ')}"?`
          : '';
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} references unknown field ${fieldName} in subgraph ${subgraphName}${suggestionStr}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      if (resolveToDirective.sourceArgs) {
        const argOfFields =
          'arguments' in fieldDef && fieldDef.arguments
            ? fieldDef.arguments.map(arg => arg.name.value)
            : [];
        for (const argName in resolveToDirective.sourceArgs) {
          const parsedPath = parseResolveToArgPath(argName);
          if (!parsedPath) {
            continue;
          }
          const topArgName = parsedPath[0]!;
          if (!argOfFields.includes(topArgName)) {
            const suggestions = suggestionList(topArgName, argOfFields);
            const suggestionStr = suggestions.length
              ? ` Did you mean "${suggestions.join(' or ')}"?`
              : '';
            errors.push(
              new GraphQLError(
                `@resolveTo on ${locationLabel} references unknown argument ${topArgName} in field ${fieldName} of subgraph ${subgraphName}${suggestionStr}`,
                {
                  nodes: astNode || undefined,
                  extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
                },
              ),
            );
          }
        }
      }
    }
  }
}

function parseResolveToArgPath(path: string): string[] | null {
  if (!path) {
    return null;
  }
  const parts: string[] = [];
  let i = 0;
  while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
    i++;
  }
  const head = path.slice(0, i);
  if (!GRAPHQL_NAME_RE.test(head)) {
    return null;
  }
  parts.push(head);
  while (i < path.length) {
    const ch = path[i]!;
    if (ch === '.') {
      i++;
      const start = i;
      while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
        i++;
      }
      if (i === start) {
        return null;
      }
      parts.push(path.slice(start, i));
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= path.length) {
        return null;
      }
      const quote = path[i]!;
      if (quote === "'" || quote === '"') {
        let key = '';
        let j = i + 1;
        let closed = false;
        for (; j < path.length; j++) {
          const c = path[j]!;
          if (c === '\\' && j + 1 < path.length) {
            key += path[++j]!;
          } else if (c === quote && path[j + 1] === ']') {
            closed = true;
            break;
          } else {
            key += c;
          }
        }
        if (!closed || !key.length) {
          return null;
        }
        parts.push(key);
        i = j + 2;
        continue;
      }
      if (quote === '`') {
        return null;
      }
      const end = path.indexOf(']', i);
      if (end < 0) {
        return null;
      }
      const seg = path.slice(i, end);
      if (!seg.length || /[[\]'"`.]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      i = end + 1;
      continue;
    }
    return null;
  }
  return parts.length > 0 ? parts : null;
}

function isValidPrefixedBracketKey(key: string, prefix: 'root' | 'args'): boolean {
  if (key === prefix || !key.startsWith(prefix)) {
    return true;
  }
  const rest = key.slice(prefix.length);
  if (rest.startsWith('#') || rest.startsWith('|')) {
    return true;
  }
  if (!rest.startsWith('[') && !rest.startsWith('.')) {
    return false;
  }
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i]!;
    if (ch === '#' || ch === '|') {
      break;
    }
    if (ch === '.') {
      i++;
      const start = i;
      while (
        i < rest.length &&
        rest[i] !== '.' &&
        rest[i] !== '[' &&
        rest[i] !== ']' &&
        rest[i] !== '#' &&
        rest[i] !== '|'
      ) {
        i++;
      }
      if (i === start) {
        return false;
      }
      if (/['"`]/.test(rest.slice(start, i))) {
        return false;
      }
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= rest.length) {
        return false;
      }
      const quote = rest[i]!;
      if (quote === '`') {
        return false;
      }
      if (quote === "'" || quote === '"') {
        let len = 0;
        let j = i + 1;
        let closed = false;
        for (; j < rest.length; j++) {
          const c = rest[j]!;
          if (c === '\\' && j + 1 < rest.length) {
            j++;
            len++;
          } else if (c === quote && rest[j + 1] === ']') {
            closed = true;
            break;
          } else {
            len++;
          }
        }
        if (!closed || !len) {
          return false;
        }
        i = j + 2;
        continue;
      }
      const end = rest.indexOf(']', i);
      if (end < 0) {
        return false;
      }
      const seg = rest.slice(i, end);
      if (!seg.length || /['"`[.#|]/.test(seg)) {
        return false;
      }
      i = end + 1;
      continue;
    }
    return false;
  }
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateResolveToArgValue(
  value: unknown,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (typeof value === 'string') {
    for (const key of getInterpolationKeys(value)) {
      const root = key.split(/[.#|[\]]/, 1)[0] ?? '';
      if (!RESOLVE_TO_INTERPOLATION_ROOTS.has(root)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} uses unsupported interpolation root "${root}" in ${argField}.${fullPath} (allowed roots: ${ALLOWED_ROOTS_LABEL})`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      if (root === 'root' && !isValidPrefixedBracketKey(key, 'root')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed root bracket expression "{${key}}" in ${argField}.${fullPath}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
      } else if (root === 'args' && !isValidPrefixedBracketKey(key, 'args')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed args bracket expression "{${key}}" in ${argField}.${fullPath}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
      }
    }
    return;
  }
  if (typeof value === 'boolean' || value === null) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has non-finite numeric value in ${argField}.${fullPath}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      validateResolveToArgValue(
        value[i],
        locationLabel,
        argField,
        `${fullPath}[${i}]`,
        errors,
        astNode,
      );
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fullPath}.${k}`;
      if (!parseResolveToArgPath(nextPath)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has invalid argument path "${nextPath}" in ${argField}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      validateResolveToArgValue(v, locationLabel, argField, nextPath, errors, astNode);
    }
    return;
  }
  errors.push(
    new GraphQLError(
      `@resolveTo on ${locationLabel} has unsupported value type "${typeof value}" in ${argField}.${fullPath}`,
      {
        nodes: astNode || undefined,
        extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
      },
    ),
  );
}

function validateResolveToArgMap(
  argMap: Record<string, unknown> | undefined,
  locationLabel: string,
  argField: 'sourceArgs' | 'additionalArgs',
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (!argMap) {
    return;
  }
  for (const [argName, value] of Object.entries(argMap)) {
    if (!parseResolveToArgPath(argName)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has invalid argument path "${argName}" in ${argField}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    validateResolveToArgValue(value, locationLabel, argField, argName, errors, astNode);
  }
}

function validateResolveToShape(
  resolveToDirective: ResolveToLike,
  locationLabel: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  const hasKeyField = Boolean(resolveToDirective.keyField);
  const hasKeysArg = Boolean(resolveToDirective.keysArg);
  const hasValueKeyField = Boolean(resolveToDirective.valueKeyField);

  if (hasKeyField && !hasKeysArg) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keyField without keysArg; batch @resolveTo requires both keyField and keysArg`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasKeysArg && !hasKeyField) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField; batch @resolveTo requires both keyField and keysArg`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasValueKeyField && !hasKeysArg && !hasKeyField) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies valueKeyField without keyField and keysArg; valueKeyField requires a batch @resolveTo`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  }

  if (resolveToDirective.keysArg && !parseResolveToArgPath(resolveToDirective.keysArg)) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} has invalid keysArg path "${resolveToDirective.keysArg}"`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  }

  validateResolveToArgMap(
    resolveToDirective.sourceArgs,
    locationLabel,
    'sourceArgs',
    errors,
    astNode,
  );
  validateResolveToArgMap(
    resolveToDirective.additionalArgs,
    locationLabel,
    'additionalArgs',
    errors,
    astNode,
  );
}

function readJoinGraphEnumToName(schema: ReturnType<typeof buildSchema>): Map<string, string> {
  const map = new Map<string, string>();
  const joinGraph = schema.getType('join__Graph');
  if (!isEnumType(joinGraph)) {
    return map;
  }
  for (const value of joinGraph.getValues()) {
    const dirs = getDirectiveExtensions(value, schema);
    const joinGraphDir = dirs?.join__graph?.[0] as { name?: string } | undefined;
    if (joinGraphDir?.name) {
      map.set(value.name, joinGraphDir.name);
    }
  }
  return map;
}

/** True when the schema defines or applies Federation Spec draft lookup directives. */
function schemaHasFederationLookupDirectives(schema: ReturnType<typeof buildSchema>): boolean {
  if (
    schema.getDirective('lookup') ||
    schema.getDirective('is') ||
    schema.getDirective('internal')
  ) {
    return true;
  }
  for (const type of Object.values(schema.getTypeMap())) {
    if ((!isObjectType(type) && !isInterfaceType(type)) || type.name.startsWith('__')) {
      continue;
    }
    const typeDirs = getDirectiveExtensions(type, schema);
    if (typeDirs?.internal?.length) {
      return true;
    }
    for (const field of Object.values(type.getFields())) {
      const fieldDirs = getDirectiveExtensions(field, schema);
      if (fieldDirs?.lookup?.length || fieldDirs?.internal?.length) {
        return true;
      }
      for (const arg of field.args) {
        if (getDirectiveExtensions(arg, schema)?.is?.length) {
          return true;
        }
      }
    }
  }
  return false;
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
