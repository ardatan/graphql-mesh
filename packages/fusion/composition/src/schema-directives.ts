import type {
  ConstArgumentNode,
  ConstDirectiveNode,
  ConstValueNode,
  DefinitionNode,
  DirectiveDefinitionNode,
  DocumentNode,
  EnumTypeDefinitionNode,
  GraphQLInputType,
  StringValueNode,
  TypeNode,
} from 'graphql';
import {
  buildASTSchema,
  GraphQLError,
  isInputObjectType,
  isLeafType,
  isListType,
  isNonNullType,
  isRequiredArgument,
  isRequiredInputField,
  Kind,
  parse,
  print,
  valueFromAST,
  visit,
} from 'graphql';
import { isMeshSpecLinkUrl, MESH_CORE_SPEC_URL, parseMeshSpecUrl } from '@graphql-mesh/utils';
import { astFromValueUntyped } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { prepareJoinDirectiveArgs } from './ast-from-value-block.js';
import { assertValidTransportArgs } from './validate/index.js';

export interface CollectedSchemaDirective {
  name: string;
  args: Record<string, unknown>;
  isConnectSource: boolean;
  definition?: DirectiveDefinitionNode;
  argumentNodes?: readonly ConstArgumentNode[];
}

const CONNECT_SPEC_PREFIX = 'https://specs.apollo.dev/connect';
const FEDERATION_SPEC_PREFIX = 'https://specs.apollo.dev/federation/';

const JOIN_DIRECTIVE_DEFS = /* GraphQL */ `
  directive @join__directive(
    graphs: [join__Graph!]
    name: String!
    args: join__DirectiveArguments
  ) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION
  scalar join__DirectiveArguments
`;

const DEFAULT_TRANSPORT_DIRECTIVE_SDL = /* GraphQL */ `
  scalar TransportOptions
  directive @transport(
    subgraph: String!
    kind: String!
    location: String
    headers: [[String]]
    options: TransportOptions
  ) repeatable on SCHEMA
`;

const DEFAULT_APOLLO_SOURCE_DIRECTIVE_SDL = /* GraphQL */ `
  directive @source(name: String!, http: SourceHTTP) repeatable on SCHEMA
`;

/**
 * Collect SCHEMA directive applications (Connectors `@source`, Mesh `@transport`,
 * and any other defined/linked SCHEMA directives except `@link` and
 * `@composeDirective`) per subgraph into an in-memory map before calling Guild's
 * `composeServices`, which only emits `@link` on its supergraph `schema` node.
 *
 * Only Mesh `@transport`, Connectors `@source`, and directives whose local
 * definition allows `SCHEMA` are collected. Anything else on `schema` (unknown
 * directives, or linked directives such as Federation `@key` that are not valid on
 * `schema`) is left in place so Guild validation rejects it instead of silently
 * accepting invalid SDL. Raw Mesh `@transport` applications are validated before
 * they are stripped.
 */
export function collectSchemaDirectivesBeforeGuild(annotatedSubgraphs: ServiceDefinition[]): {
  subgraphs: ServiceDefinition[];
  collectedBySubgraph: Map<string, CollectedSchemaDirective[]>;
} {
  const collectedBySubgraph = new Map<string, CollectedSchemaDirective[]>();

  const subgraphs = annotatedSubgraphs.map(subgraph => {
    const doc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    const directiveDefs = new Map<string, DirectiveDefinitionNode>();
    const connectSourceLocalNames = new Set<string>();
    const meshTransportLocalNames = new Set<string>();
    let connectSourceWasAliased = false;
    let composeDirectiveLocalName = 'composeDirective';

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
        } else if (url.startsWith(FEDERATION_SPEC_PREFIX)) {
          const importedCompose = findImportedLocalName(dir, '@composeDirective');
          if (importedCompose) {
            composeDirectiveLocalName = importedCompose;
          }
        } else if (isMeshSpecLinkUrl(url)) {
          const importedTransport = findImportedLocalName(dir, '@transport');
          if (importedTransport) {
            meshTransportLocalNames.add(importedTransport);
          }
        }
      }
    }

    const entries: CollectedSchemaDirective[] = [];
    const strippedDirectives = new Set<ConstDirectiveNode>();

    for (const def of doc.definitions) {
      if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
        continue;
      }
      for (const dir of def.directives || []) {
        if (
          dir.name.value === 'link' ||
          dir.name.value === 'composeDirective' ||
          dir.name.value === composeDirectiveLocalName
        ) {
          continue;
        }

        const args = constDirectiveArgsToJs(dir);
        const defNode = directiveDefs.get(dir.name.value);
        const isSchemaDef = Boolean(defNode?.locations.some(loc => loc.value === 'SCHEMA'));
        const isConnectSource =
          connectSourceLocalNames.has(dir.name.value) ||
          (!connectSourceWasAliased &&
            dir.name.value === 'source' &&
            isUnlinkedConnectSourceApplication(args, defNode));
        const isMeshTransport =
          meshTransportLocalNames.has(dir.name.value) ||
          (dir.name.value === 'transport' && isSchemaDef);
        const isKnownSchemaDirective = isConnectSource || isMeshTransport || isSchemaDef;

        if (!isKnownSchemaDirective) {
          // Leave unknown/undefined directives in place so Guild rejects them.
          continue;
        }

        if (isMeshTransport) {
          assertValidTransportArgs(args, subgraph.name);
        }

        strippedDirectives.add(dir);
        const canonicalName = isConnectSource
          ? 'source'
          : isMeshTransport
            ? 'transport'
            : dir.name.value;

        entries.push({
          name: canonicalName,
          args,
          isConnectSource,
          definition: defNode,
          argumentNodes: dir.arguments,
        });
      }
    }

    if (entries.length === 0) {
      return subgraph;
    }

    collectedBySubgraph.set(subgraph.name, entries);

    const nextDefinitions = doc.definitions.map(def => {
      if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
        return def;
      }
      const nextDirs = (def.directives || []).filter(dir => !strippedDirectives.has(dir));
      return { ...def, directives: nextDirs };
    });

    const nextDoc: DocumentNode = { kind: Kind.DOCUMENT, definitions: nextDefinitions };
    return {
      ...subgraph,
      typeDefs: nextDoc,
    };
  });

  return { subgraphs, collectedBySubgraph };
}

/**
 * Stamp the SCHEMA directive applications collected before Guild composition
 * onto the composed supergraph's `schema` node.
 */
export function stampSchemaDirectivesOnSupergraph(
  supergraphSdl: string,
  collectedBySubgraph: Map<string, CollectedSchemaDirective[]>,
): string {
  if (collectedBySubgraph.size === 0) {
    return supergraphSdl;
  }

  const document = parse(supergraphSdl, { noLocation: true });
  const subgraphToGraphEnum = readJoinGraphNameToEnum(document);

  const existingDirectiveNames = new Set<string>();
  let hasObjMap = false;
  let hasTransportOptions = false;
  let hasSourceHTTP = false;
  let hasJoinDirectiveArgs = false;
  let hasMeshCoreLink = false;

  for (const def of document.definitions) {
    if (def.kind === Kind.DIRECTIVE_DEFINITION) {
      existingDirectiveNames.add(def.name.value);
    } else if (def.kind === Kind.SCALAR_TYPE_DEFINITION && def.name.value === 'ObjMap') {
      hasObjMap = true;
    } else if (def.kind === Kind.SCALAR_TYPE_DEFINITION && def.name.value === 'TransportOptions') {
      hasTransportOptions = true;
    } else if (
      def.kind === Kind.SCALAR_TYPE_DEFINITION &&
      def.name.value === 'join__DirectiveArguments'
    ) {
      hasJoinDirectiveArgs = true;
    } else if (def.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION && def.name.value === 'SourceHTTP') {
      hasSourceHTTP = true;
    } else if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      for (const dir of def.directives || []) {
        if (dir.name.value !== 'link') {
          continue;
        }
        const url = getStringArg(dir, 'url');
        if (url && isMeshSpecLinkUrl(url)) {
          const parsed = parseMeshSpecUrl(url);
          if (parsed?.name === 'core' || url === MESH_CORE_SPEC_URL) {
            hasMeshCoreLink = true;
          }
        }
      }
    }
  }

  const schemaDirectiveNodes: ConstDirectiveNode[] = [];
  const definitionsToAppend: DefinitionNode[] = [];
  let emittedJoinSource = false;
  let emittedRawSource = false;
  let stampedTransport = false;
  const nativeApplications: { subgraphName: string; node: ConstDirectiveNode }[] = [];
  const emittedDefinitions = new Map<string, DirectiveDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.DIRECTIVE_DEFINITION) {
      emittedDefinitions.set(def.name.value, def);
    }
  }

  for (const [subgraphName, entries] of collectedBySubgraph) {
    const graphEnum = subgraphToGraphEnum.get(subgraphName);
    for (const entry of entries) {
      if (entry.isConnectSource) {
        if (graphEnum) {
          schemaDirectiveNodes.push(buildJoinDirective(graphEnum, 'source', entry.args));
          emittedJoinSource = true;
        } else {
          schemaDirectiveNodes.push(buildConstDirective('source', entry.args));
          emittedRawSource = true;
        }
        continue;
      }

      if (entry.name === 'transport') {
        stampedTransport = true;
      }
      if (entry.name === 'transport') {
        schemaDirectiveNodes.push(buildConstDirective(entry.name, entry.args));
      } else {
        const node = entry.argumentNodes
          ? buildDirectiveFromArgumentNodes(entry.name, entry.argumentNodes)
          : buildConstDirective(entry.name, entry.args);
        schemaDirectiveNodes.push(node);
        nativeApplications.push({ subgraphName, node });
      }

      if (
        entry.name !== 'transport' &&
        entry.definition &&
        !existingDirectiveNames.has(entry.name)
      ) {
        definitionsToAppend.push(entry.definition);
        emittedDefinitions.set(entry.name, entry.definition);
        existingDirectiveNames.add(entry.name);
      }
    }
  }

  if (stampedTransport && !existingDirectiveNames.has('transport')) {
    const transportSdl = hasTransportOptions
      ? DEFAULT_TRANSPORT_DIRECTIVE_SDL.replace(/^\s*scalar TransportOptions\s*$/m, '')
      : DEFAULT_TRANSPORT_DIRECTIVE_SDL;
    definitionsToAppend.push(...parse(transportSdl, { noLocation: true }).definitions);
    existingDirectiveNames.add('transport');
  }

  if (emittedRawSource && !existingDirectiveNames.has('source')) {
    if (hasSourceHTTP) {
      definitionsToAppend.push(
        ...parse(DEFAULT_APOLLO_SOURCE_DIRECTIVE_SDL, { noLocation: true }).definitions,
      );
    } else {
      if (!hasObjMap) {
        definitionsToAppend.push(...parse('scalar ObjMap', { noLocation: true }).definitions);
        hasObjMap = true;
      }
      definitionsToAppend.push(
        ...parse('directive @source(name: String!, http: ObjMap) repeatable on SCHEMA', {
          noLocation: true,
        }).definitions,
      );
    }
    existingDirectiveNames.add('source');
  }

  if (emittedJoinSource && !existingDirectiveNames.has('join__directive')) {
    const joinSdl = hasJoinDirectiveArgs
      ? JOIN_DIRECTIVE_DEFS.replace(/^\s*scalar join__DirectiveArguments\s*$/m, '')
      : JOIN_DIRECTIVE_DEFS;
    definitionsToAppend.push(...parse(joinSdl, { noLocation: true }).definitions);
    existingDirectiveNames.add('join__directive');
  }

  let schemaDirectivesApplied = false;
  const withDirectives = visit(document, {
    SchemaDefinition(node) {
      if (schemaDirectivesApplied) {
        return node;
      }
      schemaDirectivesApplied = true;
      const updated = rewriteSchemaLinks(node, {
        stampedTransport,
        emittedRawSource,
        addMeshCoreLink: stampedTransport && !hasMeshCoreLink,
      });
      return {
        ...updated,
        directives: [...(updated.directives || []), ...schemaDirectiveNodes],
      };
    },
    SchemaExtension(node) {
      if (schemaDirectivesApplied) {
        return node;
      }
      schemaDirectivesApplied = true;
      const updated = rewriteSchemaLinks(node, {
        stampedTransport,
        emittedRawSource,
        addMeshCoreLink: stampedTransport && !hasMeshCoreLink,
      });
      return {
        ...updated,
        directives: [...(updated.directives || []), ...schemaDirectiveNodes],
      };
    },
  });

  const finalDocument: DocumentNode = definitionsToAppend.length
    ? {
        ...withDirectives,
        definitions: [...withDirectives.definitions, ...definitionsToAppend],
      }
    : withDirectives;

  if (nativeApplications.length > 0) {
    validateNativeSchemaApplications(finalDocument, nativeApplications, emittedDefinitions);
  }

  return print(finalDocument).trim();
}

function validateNativeSchemaApplications(
  document: DocumentNode,
  applications: { subgraphName: string; node: ConstDirectiveNode }[],
  emittedDefinitions: Map<string, DirectiveDefinitionNode>,
): void {
  const owners = new Map<string, string[]>();
  for (const { subgraphName, node } of applications) {
    const list = owners.get(node.name.value) || [];
    list.push(subgraphName);
    owners.set(node.name.value, list);
  }
  for (const [name, subgraphNames] of owners) {
    const definition = emittedDefinitions.get(name);
    if (subgraphNames.length > 1 && definition && !definition.repeatable) {
      throw new GraphQLError(
        `Directive "@${name}" is not repeatable but is applied to the supergraph schema by ${subgraphNames.length} applications (subgraphs: ${[...new Set(subgraphNames)].join(', ')}).`,
      );
    }
  }

  const schema = buildASTSchema(document, { assumeValidSDL: true });
  for (const { subgraphName, node } of applications) {
    const directive = schema.getDirective(node.name.value);
    if (!directive) {
      continue;
    }
    const where = `(subgraph: ${subgraphName}, directive: @${directive.name})`;
    const provided = new Map<string, ConstArgumentNode>();
    for (const arg of node.arguments || []) {
      if (provided.has(arg.name.value)) {
        throw new GraphQLError(
          `Duplicate argument "${arg.name.value}" on the stamped schema directive "@${directive.name}" ${where}.`,
        );
      }
      provided.set(arg.name.value, arg);
    }
    for (const argName of provided.keys()) {
      if (!directive.args.some(arg => arg.name === argName)) {
        throw new GraphQLError(
          `Unknown argument "${argName}" on the stamped schema directive "@${directive.name}" ${where}.`,
        );
      }
    }
    for (const argDef of directive.args) {
      const argNode = provided.get(argDef.name);
      if (!argNode) {
        if (isRequiredArgument(argDef)) {
          throw new GraphQLError(
            `Missing required argument "${argDef.name}" on the stamped schema directive "@${directive.name}" ${where}.`,
          );
        }
        continue;
      }
      if (!isValidConstValueForInputType(argNode.value, argDef.type)) {
        throw new GraphQLError(
          `Argument "${argDef.name}" of the stamped schema directive "@${directive.name}" ${where} does not match the emitted definition (${argDef.type.toString()}).`,
        );
      }
    }
  }
}

function isValidConstValueForInputType(valueNode: ConstValueNode, type: GraphQLInputType): boolean {
  if (isNonNullType(type)) {
    if (valueNode.kind === Kind.NULL) {
      return false;
    }
    return isValidConstValueForInputType(valueNode, type.ofType);
  }
  if (valueNode.kind === Kind.NULL) {
    return true;
  }
  if (isListType(type)) {
    if (valueNode.kind === Kind.LIST) {
      return valueNode.values.every(item => isValidConstValueForInputType(item, type.ofType));
    }
    return isValidConstValueForInputType(valueNode, type.ofType);
  }
  if (isInputObjectType(type)) {
    if (valueNode.kind !== Kind.OBJECT) {
      return false;
    }
    const fieldDefs = type.getFields();
    const fieldNodes = new Map<string, ConstValueNode>();
    for (const field of valueNode.fields) {
      if (!Object.hasOwn(fieldDefs, field.name.value) || fieldNodes.has(field.name.value)) {
        return false;
      }
      fieldNodes.set(field.name.value, field.value);
    }
    for (const field of Object.values(fieldDefs)) {
      const fieldValueNode = fieldNodes.get(field.name);
      if (!fieldValueNode) {
        if (isRequiredInputField(field)) {
          return false;
        }
        continue;
      }
      if (!isValidConstValueForInputType(fieldValueNode, field.type)) {
        return false;
      }
    }
    if ((type as { isOneOf?: boolean }).isOneOf) {
      if (fieldNodes.size !== 1) {
        return false;
      }
      const onlyValue = [...fieldNodes.values()][0];
      if (!onlyValue || onlyValue.kind === Kind.NULL) {
        return false;
      }
    }
    return true;
  }
  if (isLeafType(type)) {
    return valueFromAST(valueNode, type) !== undefined;
  }
  return false;
}

function buildDirectiveFromArgumentNodes(
  name: string,
  argumentNodes: readonly ConstArgumentNode[],
): ConstDirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: name },
    arguments: [...argumentNodes],
  };
}

function rewriteSchemaLinks<T extends { directives?: readonly ConstDirectiveNode[] }>(
  node: T,
  opts: {
    stampedTransport: boolean;
    emittedRawSource: boolean;
    addMeshCoreLink: boolean;
  },
): T {
  const existing = [...(node.directives || [])].map(directive => {
    if (directive.name.value !== 'link') {
      return directive;
    }
    const url = getStringArg(directive, 'url');
    if (!url) {
      return directive;
    }
    if (opts.stampedTransport && isMeshSpecLinkUrl(url)) {
      const parsed = parseMeshSpecUrl(url);
      if (parsed?.name === 'core' || url === MESH_CORE_SPEC_URL) {
        return ensureImport(directive, '@transport');
      }
    }
    if (opts.emittedRawSource && url.startsWith(CONNECT_SPEC_PREFIX)) {
      return ensureImport(directive, '@source');
    }
    return directive;
  });

  if (opts.addMeshCoreLink) {
    existing.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'url' },
          value: { kind: Kind.STRING, value: MESH_CORE_SPEC_URL },
        },
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'import' },
          value: {
            kind: Kind.LIST,
            values: [{ kind: Kind.STRING, value: '@transport' }],
          },
        },
      ],
    });
  }

  return {
    ...node,
    directives: existing,
  };
}

function ensureImport(directive: ConstDirectiveNode, importName: string): ConstDirectiveNode {
  const importArg = directive.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg || importArg.value.kind !== Kind.LIST) {
    const newImportArg: ConstArgumentNode = {
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: 'import' },
      value: {
        kind: Kind.LIST,
        values: [{ kind: Kind.STRING, value: importName }],
      },
    };
    return {
      ...directive,
      arguments: [
        ...(directive.arguments || []).filter(a => a.name.value !== 'import'),
        newImportArg,
      ],
    };
  }
  const values = [...importArg.value.values];
  const already = values.some(v => {
    if (v.kind === Kind.STRING) {
      return v.value === importName;
    }
    if (v.kind === Kind.OBJECT) {
      const nameField = v.fields.find(f => f.name.value === 'name');
      const asField = v.fields.find(f => f.name.value === 'as');
      const name = nameField?.value.kind === Kind.STRING ? nameField.value.value : undefined;
      const as = asField?.value.kind === Kind.STRING ? asField.value.value : undefined;
      return name === importName || as === importName;
    }
    return false;
  });
  if (already) {
    return directive;
  }
  values.push({ kind: Kind.STRING, value: importName });
  return {
    ...directive,
    arguments: directive.arguments!.map(arg =>
      arg.name.value === 'import'
        ? {
            ...arg,
            value: { kind: Kind.LIST, values },
          }
        : arg,
    ),
  };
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

function readJoinGraphNameToEnum(document: DocumentNode): Map<string, string> {
  const map = new Map<string, string>();
  for (const def of document.definitions) {
    if (def.kind !== Kind.ENUM_TYPE_DEFINITION || def.name.value !== 'join__Graph') {
      continue;
    }
    for (const value of (def as EnumTypeDefinitionNode).values || []) {
      const graphDir = value.directives?.find(d => d.name.value === 'join__graph');
      const name = graphDir ? getStringArg(graphDir, 'name') : value.name.value;
      if (name) {
        map.set(name, value.name.value);
      }
    }
  }
  return map;
}

function buildJoinDirective(
  graphEnum: string,
  name: string,
  args: Record<string, unknown>,
): ConstDirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'join__directive' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'graphs' },
        value: {
          kind: Kind.LIST,
          values: [{ kind: Kind.ENUM, value: graphEnum }],
        },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'name' },
        value: { kind: Kind.STRING, value: name },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'args' },
        value: astFromValueUntyped(prepareJoinDirectiveArgs(args)) as ConstValueNode,
      },
    ],
  };
}

function buildConstDirective(
  name: string,
  args: Record<string, unknown> | null | undefined,
): ConstDirectiveNode {
  const argumentNodes: ConstArgumentNode[] = [];
  if (args && typeof args === 'object') {
    for (const [argName, argValue] of Object.entries(args)) {
      if (argValue === undefined) {
        continue;
      }
      const valueNode = astFromValueUntyped(argValue) as ConstValueNode | null;
      if (!valueNode) {
        continue;
      }
      argumentNodes.push({
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: argName },
        value: valueNode,
      });
    }
  }
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: name },
    arguments: argumentNodes,
  };
}

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return (arg.value as StringValueNode).value;
  }
  return undefined;
}

function getNamedTypeName(typeNode: TypeNode): string {
  let current = typeNode;
  while (current.kind === Kind.NON_NULL_TYPE || current.kind === Kind.LIST_TYPE) {
    current = current.type;
  }
  return current.name.value;
}

/**
 * Unlinked fallback matcher for Connectors `@source(name: String!, http: SourceHTTP!)`.
 * When a local `directive @source` definition is present, require the Connectors
 * signature (`SCHEMA` location, `name: String`, `http: SourceHTTP | ObjMap`) so a
 * custom user SCHEMA directive named `@source` is not misclassified as a Connector.
 */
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
