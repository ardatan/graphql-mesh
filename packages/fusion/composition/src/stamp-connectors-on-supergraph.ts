import type {
  ConstDirectiveNode,
  DocumentNode,
  FieldDefinitionNode,
  InterfaceTypeDefinitionNode,
  InterfaceTypeExtensionNode,
  ObjectTypeDefinitionNode,
  ObjectTypeExtensionNode,
} from 'graphql';
import { Kind, parse, print, visit } from 'graphql';
import type { CollectedSubgraphConnectors } from './strip-connectors-before-guild.js';

const CONNECT_SPEC_PREFIX = 'https://specs.apollo.dev/connect';

/**
 * Restore collected `@connect` applications and the connect `@link` onto the
 * Guild supergraph so `finalizeConnectorsSupergraph` can rewrite them to
 * `@join__directive`.
 */
export function stampConnectorsOnSupergraph(
  supergraphSdl: string,
  collectedBySubgraph: Map<string, CollectedSubgraphConnectors>,
): string {
  if (collectedBySubgraph.size === 0) {
    return supergraphSdl;
  }

  const document = parse(supergraphSdl, { noLocation: true });
  const applications = [...collectedBySubgraph.values()].flatMap(
    collected => collected.applications,
  );
  const linkUrl =
    [...collectedBySubgraph.values()].find(collected => collected.linkUrl)?.linkUrl ||
    'https://specs.apollo.dev/connect/v0.4';

  const withConnect = visit(document, {
    ObjectTypeDefinition(node) {
      return stampTypeConnect(node, applications);
    },
    ObjectTypeExtension(node) {
      return stampTypeConnect(node, applications);
    },
    InterfaceTypeDefinition(node) {
      return stampTypeConnect(node, applications);
    },
    InterfaceTypeExtension(node) {
      return stampTypeConnect(node, applications);
    },
  });

  return print(ensureConnectLink(withConnect, linkUrl)).trim();
}

function stampTypeConnect<
  T extends
    | ObjectTypeDefinitionNode
    | ObjectTypeExtensionNode
    | InterfaceTypeDefinitionNode
    | InterfaceTypeExtensionNode,
>(node: T, applications: CollectedSubgraphConnectors['applications']): T {
  const typeApps = applications.filter(app => app.typeName === node.name.value && !app.fieldName);
  const fields = (node.fields || []).map(field =>
    stampFieldConnect(node.name.value, field, applications),
  );
  const typeDirs = appendUniqueConnect(
    node.directives,
    typeApps.flatMap(app => app.directives),
  );
  const fieldsChanged = fields.some((field, index) => field !== node.fields?.[index]);
  if (!fieldsChanged && typeDirs.length === (node.directives || []).length) {
    return node;
  }
  return {
    ...node,
    directives: typeDirs,
    fields,
  };
}

function stampFieldConnect(
  typeName: string,
  field: FieldDefinitionNode,
  applications: CollectedSubgraphConnectors['applications'],
): FieldDefinitionNode {
  const fieldApps = applications.filter(
    app => app.typeName === typeName && app.fieldName === field.name.value,
  );
  if (!fieldApps.length) {
    return field;
  }
  const directives = appendUniqueConnect(
    field.directives,
    fieldApps.flatMap(app => app.directives),
  );
  if (directives.length === (field.directives || []).length) {
    return field;
  }
  return {
    ...field,
    directives,
  };
}

function appendUniqueConnect(
  existing: readonly ConstDirectiveNode[] | undefined,
  candidates: readonly ConstDirectiveNode[],
): ConstDirectiveNode[] {
  const next = [...(existing || [])];
  for (const candidate of candidates) {
    if (!hasSameConnect(next, candidate)) {
      next.push(candidate);
    }
  }
  return next;
}

function hasSameConnect(
  existing: readonly ConstDirectiveNode[] | undefined,
  candidate: ConstDirectiveNode,
): boolean {
  return (existing || []).some(
    dir => dir.name.value === 'connect' && print(dir) === print(candidate),
  );
}

function ensureConnectLink(document: DocumentNode, linkUrl: string): DocumentNode {
  let hasConnectLink = false;
  for (const def of document.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (url?.startsWith(CONNECT_SPEC_PREFIX)) {
        hasConnectLink = true;
      }
    }
  }
  if (hasConnectLink) {
    return document;
  }

  const linkDirective: ConstDirectiveNode = {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'link' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'url' },
        value: { kind: Kind.STRING, value: linkUrl },
      },
    ],
  };

  let stamped = false;
  const next = visit(document, {
    SchemaDefinition(node) {
      stamped = true;
      return {
        ...node,
        directives: [...(node.directives || []), linkDirective],
      };
    },
  });
  if (stamped) {
    return next;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: [
      {
        kind: Kind.SCHEMA_DEFINITION,
        directives: [linkDirective],
        operationTypes: [],
      },
      ...document.definitions,
    ],
  };
}

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return arg.value.value;
  }
  return undefined;
}
