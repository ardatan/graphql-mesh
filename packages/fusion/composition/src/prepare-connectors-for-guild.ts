import type { ConstDirectiveNode, DocumentNode } from 'graphql';
import { Kind, parse, visit } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';

/**
 * Guild federation composition does not preserve `@connect` like Apollo.
 * Mesh Compose, **immediately before** `composeServices`, ensures each
 * Connectors subgraph has:
 * - `directive @connect(...)` (+ input/scalar deps) - loaders usually already
 *   register these for GraphQL.js-valid printed schemas; stamp if missing
 * - `@composeDirective(name: "@connect")` + federation `@link` import
 *
 * `@composeDirective` is Guild-only. Final supergraph drops native connect
 * via `finalizeConnectorsSupergraph` → `@join__directive`.
 *
 * Support SDL is inlined (Apollo Connectors v0.4 shapes) so this package does
 * not depend on `@graphql-mesh/transport-connect`.
 */
export function prepareConnectorsBeforeGuild(
  annotatedSubgraphs: ServiceDefinition[],
): ServiceDefinition[] {
  const connectSupportDefs = getConnectSupportDefinitions();

  return annotatedSubgraphs.map(subgraph => {
    const rawDoc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    const doc = canonicalizeAliasedConnect(rawDoc);

    if (!documentNeedsConnectCompose(doc)) {
      return subgraph;
    }

    const existingDefNames = new Set<string>();
    visit(doc, {
      DirectiveDefinition(node) {
        existingDefNames.add(node.name.value);
      },
      InputObjectTypeDefinition(node) {
        existingDefNames.add(node.name.value);
      },
      ScalarTypeDefinition(node) {
        existingDefNames.add(node.name.value);
      },
    });

    const extras = connectSupportDefs.filter(def => {
      if (
        def.kind === Kind.DIRECTIVE_DEFINITION ||
        def.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION ||
        def.kind === Kind.SCALAR_TYPE_DEFINITION
      ) {
        return !existingDefNames.has(def.name.value);
      }
      return false;
    });

    // Composition counts federation `@link` across all schema nodes - add it at most once.
    const { composeDirectiveLocalNames, preferredComposeDirectiveName } =
      collectComposeDirectiveNames(doc);
    let documentHasFedLink = false;
    visit(doc, {
      SchemaDefinition(node) {
        if (schemaNodeHasFederationLink(node.directives)) {
          documentHasFedLink = true;
        }
      },
      SchemaExtension(node) {
        if (schemaNodeHasFederationLink(node.directives)) {
          documentHasFedLink = true;
        }
      },
    });
    let fedLinkAdded = documentHasFedLink;

    let schemaTouched = false;
    const nextDoc = visit(doc, {
      SchemaDefinition(node) {
        schemaTouched = true;
        const addFed = !fedLinkAdded;
        if (addFed) {
          fedLinkAdded = true;
        }
        return {
          ...node,
          directives: ensureConnectComposeDirectives(node.directives, {
            addFederationLink: addFed,
            composeDirectiveLocalNames,
            preferredComposeDirectiveName,
          }),
        };
      },
      SchemaExtension(node) {
        schemaTouched = true;
        const addFed = !fedLinkAdded;
        if (addFed) {
          fedLinkAdded = true;
        }
        return {
          ...node,
          directives: ensureConnectComposeDirectives(node.directives, {
            addFederationLink: addFed,
            composeDirectiveLocalNames,
            preferredComposeDirectiveName,
          }),
        };
      },
    });

    let definitions = [...nextDoc.definitions, ...extras];
    if (!schemaTouched) {
      // Prefer a schema *extension* so implicit Mutation/Subscription roots stay
      // visible to federation composition (an explicit `schema { query: Query }` would drop them).
      definitions = [
        {
          kind: Kind.SCHEMA_EXTENSION,
          directives: ensureConnectComposeDirectives(undefined, {
            addFederationLink: !fedLinkAdded,
            composeDirectiveLocalNames,
            preferredComposeDirectiveName,
          }),
        },
        ...definitions,
      ];
    }

    return {
      ...subgraph,
      typeDefs: { kind: Kind.DOCUMENT, definitions },
    };
  });
}

let cachedConnectSupportDefs: DocumentNode['definitions'] | undefined;

/** Apollo Connectors v0.4 directive + input/scalar stubs (SDL only; no runtime). */
const CONNECT_SUPPORT_SDL = /* GraphQL */ `
  scalar JSONSelection
  scalar URLPathTemplate
  input HTTPHeaderMapping {
    name: String!
    value: String
    from: String
  }
  input ConnectHTTP {
    GET: URLPathTemplate
    HEAD: URLPathTemplate
    POST: URLPathTemplate
    PUT: URLPathTemplate
    PATCH: URLPathTemplate
    DELETE: URLPathTemplate
    headers: [HTTPHeaderMapping!]
    body: JSONSelection
    queryParams: JSONSelection
  }
  input SourceHTTP {
    baseURL: String!
    headers: [HTTPHeaderMapping!]
    queryParams: JSONSelection
  }
  input ConnectorErrors {
    message: JSONSelection
    extensions: JSONSelection
  }
  input BatchSettings {
    maxSize: Int
  }
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: JSONSelection!
    entity: Boolean
    errors: ConnectorErrors
    isSuccess: JSONSelection
    batch: BatchSettings
  ) repeatable on FIELD_DEFINITION | OBJECT
  directive @source(
    name: String!
    http: SourceHTTP!
    errors: ConnectorErrors
    isSuccess: JSONSelection
  ) repeatable on SCHEMA
`;

function getConnectSupportDefinitions(): DocumentNode['definitions'] {
  if (cachedConnectSupportDefs) {
    return cachedConnectSupportDefs;
  }
  cachedConnectSupportDefs = parse(CONNECT_SUPPORT_SDL, { noLocation: true }).definitions;
  return cachedConnectSupportDefs;
}

function documentNeedsConnectCompose(doc: DocumentNode): boolean {
  let needs = false;
  visit(doc, {
    Directive(node) {
      if (node.name.value === 'connect') needs = true;
    },
    SchemaDefinition(node) {
      for (const dir of node.directives || []) {
        if (dir.name.value === 'link') {
          const url = getStringArg(dir, 'url');
          if (url?.startsWith('https://specs.apollo.dev/connect')) needs = true;
        }
        if (dir.name.value === 'source' && hasHttpArg(dir)) needs = true;
      }
    },
    SchemaExtension(node) {
      for (const dir of node.directives || []) {
        if (dir.name.value === 'link') {
          const url = getStringArg(dir, 'url');
          if (url?.startsWith('https://specs.apollo.dev/connect')) needs = true;
        }
        if (dir.name.value === 'source' && hasHttpArg(dir)) needs = true;
      }
    },
  });
  return needs;
}

function hasHttpArg(directive: ConstDirectiveNode): boolean {
  return (directive.arguments || []).some(a => a.name.value === 'http');
}

function schemaNodeHasFederationLink(
  directives: readonly ConstDirectiveNode[] | undefined,
): boolean {
  return (directives || []).some(
    d =>
      d.name.value === 'link' &&
      (getStringArg(d, 'url') || '').startsWith('https://specs.apollo.dev/federation/'),
  );
}

function ensureConnectComposeDirectives(
  directives: readonly ConstDirectiveNode[] | undefined,
  opts: {
    addFederationLink: boolean;
    composeDirectiveLocalNames: ReadonlySet<string>;
    preferredComposeDirectiveName: string;
  },
): ConstDirectiveNode[] {
  const next = [...(directives || [])];
  const hasComposeConnect = next.some(
    d =>
      opts.composeDirectiveLocalNames.has(d.name.value) && getStringArg(d, 'name') === '@connect',
  );
  if (!hasComposeConnect) {
    next.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: opts.preferredComposeDirectiveName },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'name' },
          value: { kind: Kind.STRING, value: '@connect' },
        },
      ],
    });
  }

  const fedIdx = next.findIndex(
    d =>
      d.name.value === 'link' &&
      (getStringArg(d, 'url') || '').startsWith('https://specs.apollo.dev/federation/'),
  );
  if (fedIdx < 0) {
    if (!opts.addFederationLink) {
      return next;
    }
    next.push({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'url' },
          value: { kind: Kind.STRING, value: 'https://specs.apollo.dev/federation/v2.6' },
        },
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'import' },
          value: {
            kind: Kind.LIST,
            values: [{ kind: Kind.STRING, value: '@composeDirective' }],
          },
        },
      ],
    });
    return next;
  }

  const fed = next[fedIdx];
  const importArg = fed.arguments?.find(a => a.name.value === 'import');
  if (!importArg) {
    next[fedIdx] = {
      ...fed,
      arguments: [
        ...(fed.arguments || []),
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'import' },
          value: {
            kind: Kind.LIST,
            values: [{ kind: Kind.STRING, value: '@composeDirective' }],
          },
        },
      ],
    };
    return next;
  }

  // GraphQL list inputs may be a singleton value (`import: "@key"`) - normalize
  // to a list so we append `@composeDirective` without dropping existing imports.
  const existingImportValues =
    importArg.value.kind === Kind.LIST ? [...importArg.value.values] : [importArg.value];
  const already = existingImportValues.some(v => {
    if (v.kind === Kind.STRING) {
      return v.value === '@composeDirective';
    }
    if (v.kind === Kind.OBJECT) {
      const nameField = v.fields.find(f => f.name.value === 'name');
      return nameField?.value.kind === Kind.STRING && nameField.value.value === '@composeDirective';
    }
    return false;
  });
  if (!already) {
    next[fedIdx] = {
      ...fed,
      arguments: (fed.arguments || []).map(arg =>
        arg.name.value === 'import'
          ? {
              ...arg,
              value: {
                kind: Kind.LIST,
                values: [
                  ...existingImportValues,
                  { kind: Kind.STRING, value: '@composeDirective' },
                ],
              },
            }
          : arg,
      ),
    };
  } else if (importArg.value.kind !== Kind.LIST) {
    // Already has compose via singleton string - still normalize to a list.
    next[fedIdx] = {
      ...fed,
      arguments: (fed.arguments || []).map(arg =>
        arg.name.value === 'import'
          ? {
              ...arg,
              value: { kind: Kind.LIST, values: existingImportValues },
            }
          : arg,
      ),
    };
  }
  return next;
}

function collectComposeDirectiveNames(doc: DocumentNode): {
  composeDirectiveLocalNames: Set<string>;
  preferredComposeDirectiveName: string;
} {
  const composeDirectiveLocalNames = new Set<string>(['composeDirective']);
  let preferredComposeDirectiveName = 'composeDirective';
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
      composeDirectiveLocalNames.add(`${ns}__composeDirective`);
      const importArg = dir.arguments?.find(a => a.name.value === 'import');
      if (!importArg) {
        continue;
      }
      const items = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
      for (const item of items) {
        if (item.kind !== Kind.OBJECT) {
          continue;
        }
        const nameField = item.fields.find(f => f.name.value === 'name');
        const asField = item.fields.find(f => f.name.value === 'as');
        if (
          nameField?.value.kind === Kind.STRING &&
          nameField.value.value === '@composeDirective' &&
          asField?.value.kind === Kind.STRING &&
          asField.value.value.length > 0
        ) {
          const local = asField.value.value.startsWith('@')
            ? asField.value.value.slice(1)
            : asField.value.value;
          if (local) {
            composeDirectiveLocalNames.add(local);
            preferredComposeDirectiveName = local;
          }
        }
      }
    }
  }
  return { composeDirectiveLocalNames, preferredComposeDirectiveName };
}

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return arg.value.value;
  }
  return undefined;
}

/**
 * Canonicalize an aliased or namespace-prefixed Connectors `@connect` import
 * (for example `{ name: "@connect", as: "@apiConnect" }` or `connect__connect`)
 * to bare `@connect` across directive applications, definitions, `@composeDirective`
 * references, and `@link` imports before federation composition.
 */
export function canonicalizeAliasedConnect(doc: DocumentNode): DocumentNode {
  const aliasedConnectNames = new Set<string>();
  const { composeDirectiveLocalNames } = collectComposeDirectiveNames(doc);
  for (const def of doc.definitions) {
    if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
      continue;
    }
    for (const dir of def.directives || []) {
      if (dir.name.value !== 'link') {
        continue;
      }
      const url = getStringArg(dir, 'url');
      if (!url?.startsWith('https://specs.apollo.dev/connect')) {
        continue;
      }
      const ns = getStringArg(dir, 'as') || 'connect';
      aliasedConnectNames.add(`${ns}__connect`);
      const importArg = dir.arguments?.find(a => a.name.value === 'import');
      if (!importArg) {
        continue;
      }
      const items = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
      for (const item of items) {
        if (item.kind !== Kind.OBJECT) {
          continue;
        }
        const nameField = item.fields.find(f => f.name.value === 'name');
        const asField = item.fields.find(f => f.name.value === 'as');
        if (
          nameField?.value.kind === Kind.STRING &&
          nameField.value.value === '@connect' &&
          asField?.value.kind === Kind.STRING &&
          asField.value.value !== '@connect'
        ) {
          const local = asField.value.value.startsWith('@')
            ? asField.value.value.slice(1)
            : asField.value.value;
          if (local && local !== 'connect') {
            aliasedConnectNames.add(local);
          }
        }
      }
    }
  }

  if (aliasedConnectNames.size === 0) {
    return doc;
  }

  const isAliasedConnectComposeDirective = (dir: ConstDirectiveNode): boolean => {
    if (!composeDirectiveLocalNames.has(dir.name.value)) {
      return false;
    }
    const targetName = getStringArg(dir, 'name');
    if (!targetName) {
      return false;
    }
    const bareTarget = targetName.startsWith('@') ? targetName.slice(1) : targetName;
    return aliasedConnectNames.has(bareTarget);
  };

  let hasAliasedUsageOrDef = false;
  visit(doc, {
    Directive(node) {
      if (
        aliasedConnectNames.has(node.name.value) ||
        isAliasedConnectComposeDirective(node as ConstDirectiveNode)
      ) {
        hasAliasedUsageOrDef = true;
      }
    },
    DirectiveDefinition(node) {
      if (aliasedConnectNames.has(node.name.value)) {
        hasAliasedUsageOrDef = true;
      }
    },
  });
  if (!hasAliasedUsageOrDef) {
    return doc;
  }

  const rewritten = visit(doc, {
    Directive(node) {
      if (node.name.value === 'link') {
        const url = getStringArg(node as ConstDirectiveNode, 'url');
        if (!url?.startsWith('https://specs.apollo.dev/connect')) {
          return undefined;
        }
        const importArg = node.arguments?.find(a => a.name.value === 'import');
        if (!importArg) {
          return undefined;
        }
        const items =
          importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
        const nextItems = items.map(item => {
          if (item.kind === Kind.OBJECT) {
            const nameField = item.fields.find(f => f.name.value === 'name');
            if (nameField?.value.kind === Kind.STRING && nameField.value.value === '@connect') {
              return { kind: Kind.STRING, value: '@connect' } as const;
            }
          }
          return item;
        });
        return {
          ...node,
          arguments: (node.arguments || []).map(arg =>
            arg.name.value === 'import'
              ? { ...arg, value: { kind: Kind.LIST, values: nextItems } }
              : arg,
          ),
        };
      }
      if (isAliasedConnectComposeDirective(node as ConstDirectiveNode)) {
        return {
          ...node,
          arguments: (node.arguments || []).map(arg =>
            arg.name.value === 'name'
              ? { ...arg, value: { kind: Kind.STRING, value: '@connect' } }
              : arg,
          ),
        };
      }
      if (aliasedConnectNames.has(node.name.value)) {
        return { ...node, name: { kind: Kind.NAME, value: 'connect' } };
      }
      return undefined;
    },
    DirectiveDefinition(node) {
      if (aliasedConnectNames.has(node.name.value)) {
        return { ...node, name: { kind: Kind.NAME, value: 'connect' } };
      }
      return undefined;
    },
  });

  // Deduplicate `@composeDirective(name: "@connect")` if both an aliased and
  // canonical `@composeDirective` were present on the same schema node.
  return visit(rewritten, {
    SchemaDefinition(node) {
      return dedupeConnectComposeDirectives(node, composeDirectiveLocalNames);
    },
    SchemaExtension(node) {
      return dedupeConnectComposeDirectives(node, composeDirectiveLocalNames);
    },
  });
}

function dedupeConnectComposeDirectives<T extends { directives?: readonly ConstDirectiveNode[] }>(
  node: T,
  composeDirectiveLocalNames: ReadonlySet<string>,
): T {
  if (!node.directives?.length) {
    return node;
  }
  let seenConnect = false;
  const next = node.directives.filter(dir => {
    if (
      composeDirectiveLocalNames.has(dir.name.value) &&
      getStringArg(dir, 'name') === '@connect'
    ) {
      if (seenConnect) {
        return false;
      }
      seenConnect = true;
    }
    return true;
  });
  return next.length === node.directives.length ? node : { ...node, directives: next };
}
