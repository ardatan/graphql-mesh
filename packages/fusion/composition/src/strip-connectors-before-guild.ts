import type { ConstDirectiveNode, DocumentNode, FieldDefinitionNode } from 'graphql';
import { Kind, parse, visit } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { canonicalizeAliasedConnect } from './prepare-connectors-for-guild.js';

const CONNECT_SPEC_PREFIX = 'https://specs.apollo.dev/connect';

export interface CollectedConnectApplication {
  typeName: string;
  fieldName?: string;
  directives: ConstDirectiveNode[];
}

export interface CollectedSubgraphConnectors {
  linkUrl: string;
  applications: CollectedConnectApplication[];
}

/**
 * Guild 0.30 accepts Federation `@link` versions up to v2.14, but still rejects
 * Connectors `@link` on Federation v2.10+. Collect `@connect` applications, then
 * strip the connect feature from the copy handed to Guild.
 * `stampConnectorsOnSupergraph` writes the applications back after composition.
 */
export function stripConnectorsBeforeGuild(annotatedSubgraphs: ServiceDefinition[]): {
  subgraphs: ServiceDefinition[];
  collectedBySubgraph: Map<string, CollectedSubgraphConnectors>;
} {
  const collectedBySubgraph = new Map<string, CollectedSubgraphConnectors>();

  const subgraphs = annotatedSubgraphs.map(subgraph => {
    const rawDoc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;
    const doc = canonicalizeAliasedConnect(rawDoc);
    const collected = collectConnectors(doc);
    if (!collected) {
      return subgraph;
    }
    collectedBySubgraph.set(subgraph.name, collected);
    return {
      ...subgraph,
      typeDefs: stripConnectorsFromDoc(doc),
    };
  });

  return { subgraphs, collectedBySubgraph };
}

function collectConnectors(doc: DocumentNode): CollectedSubgraphConnectors | undefined {
  let linkUrl: string | undefined;
  const applications: CollectedConnectApplication[] = [];

  for (const def of doc.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (url?.startsWith(CONNECT_SPEC_PREFIX)) {
        linkUrl = url;
      }
    }
  }

  const collectFromType = (
    typeName: string,
    directives: readonly ConstDirectiveNode[] | undefined,
    fields: readonly FieldDefinitionNode[] | undefined,
  ) => {
    const typeConnect = connectDirectives(directives);
    if (typeConnect.length) {
      applications.push({ typeName, directives: typeConnect });
    }
    for (const field of fields || []) {
      const fieldConnect = connectDirectives(field.directives);
      if (fieldConnect.length) {
        applications.push({
          typeName,
          fieldName: field.name.value,
          directives: fieldConnect,
        });
      }
    }
  };

  for (const def of doc.definitions) {
    if (
      def.kind === Kind.OBJECT_TYPE_DEFINITION ||
      def.kind === Kind.OBJECT_TYPE_EXTENSION ||
      def.kind === Kind.INTERFACE_TYPE_DEFINITION ||
      def.kind === Kind.INTERFACE_TYPE_EXTENSION
    ) {
      collectFromType(def.name.value, def.directives, def.fields);
    }
  }

  if (!linkUrl && applications.length === 0) {
    return undefined;
  }
  return {
    linkUrl: linkUrl || 'https://specs.apollo.dev/connect/v0.4',
    applications,
  };
}

function stripConnectorsFromDoc(doc: DocumentNode): DocumentNode {
  const composeDirectiveLocalNames = collectComposeDirectiveLocalNames(doc);
  const withoutConnect = visit(doc, {
    Directive(node) {
      if (node.name.value === 'connect') {
        return null;
      }
      if (node.name.value === 'link') {
        const url = getStringArg(node as ConstDirectiveNode, 'url');
        if (url?.startsWith(CONNECT_SPEC_PREFIX)) {
          return null;
        }
      }
      if (
        composeDirectiveLocalNames.has(node.name.value) &&
        getStringArg(node as ConstDirectiveNode, 'name') === '@connect'
      ) {
        return null;
      }
      return undefined;
    },
    DirectiveDefinition(node) {
      if (node.name.value === 'connect') {
        return null;
      }
      return undefined;
    },
  });

  return withoutConnect;
}

function collectComposeDirectiveLocalNames(doc: DocumentNode): Set<string> {
  const names = new Set<string>(['composeDirective']);
  for (const def of doc.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (!url?.startsWith('https://specs.apollo.dev/federation/')) {
        continue;
      }
      const ns = getStringArg(dir, 'as') || 'federation';
      names.add(`${ns}__composeDirective`);
      const importArg = dir.arguments?.find(arg => arg.name.value === 'import');
      if (!importArg) {
        continue;
      }
      const items = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
      for (const item of items) {
        if (item.kind !== Kind.OBJECT) {
          continue;
        }
        const nameField = item.fields.find(field => field.name.value === 'name');
        const asField = item.fields.find(field => field.name.value === 'as');
        if (
          nameField?.value.kind === Kind.STRING &&
          nameField.value.value === '@composeDirective' &&
          asField?.value.kind === Kind.STRING &&
          asField.value.value.length > 0
        ) {
          names.add(
            asField.value.value.startsWith('@')
              ? asField.value.value.slice(1)
              : asField.value.value,
          );
        }
      }
    }
  }
  return names;
}

function connectDirectives(
  directives: readonly ConstDirectiveNode[] | undefined,
): ConstDirectiveNode[] {
  return (directives || []).filter(dir => dir.name.value === 'connect');
}

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return arg.value.value;
  }
  return undefined;
}
