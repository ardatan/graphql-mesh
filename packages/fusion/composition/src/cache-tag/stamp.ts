import type {
  ConstArgumentNode,
  ConstDirectiveNode,
  ConstValueNode,
  DocumentNode,
  EnumTypeDefinitionNode,
} from 'graphql';
import { Kind, parse, print, visit } from 'graphql';
import { astFromValueUntyped } from '@graphql-tools/utils';
import { prepareJoinDirectiveArgs } from '../ast-from-value-block.js';
import { getQueryTypeName, getStringArg, type CollectedSubgraphCacheTags } from './format.js';

export const CACHE_TAG_SUPERGRAPH_SPEC = 'https://specs.apollo.dev/cacheTag/v0.1';
const JOIN_V05 = 'https://specs.apollo.dev/join/v0.5';

const JOIN_DIRECTIVE_DEFS = /* GraphQL */ `
  directive @join__directive(
    graphs: [join__Graph!]
    name: String!
    args: join__DirectiveArguments
  ) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION
  scalar join__DirectiveArguments
`;

/**
 * Stamp collected Federation v2.12 `@cacheTag` directives onto the composed
 * supergraph using the canonical `@join__directive(graphs:, name: "cacheTag", args: { format })`
 * form and `@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)`.
 */
export function stampCacheTagsOnSupergraph(
  supergraphSdl: string,
  collectedBySubgraph: Map<string, CollectedSubgraphCacheTags>,
): string {
  if (collectedBySubgraph.size === 0) {
    return supergraphSdl;
  }

  const document = parse(supergraphSdl, { noLocation: true });
  const subgraphToGraphEnum = readJoinGraphNameToEnum(document);
  const supergraphQueryTypeName = getQueryTypeName(document);

  // Merge identical formats across subgraphs into one @join__directive with combined graphs list.
  const objectTags = new Map<string, Map<string, Set<string>>>();
  const queryFieldTags = new Map<string, Map<string, Set<string>>>();

  for (const [subgraphName, collected] of collectedBySubgraph) {
    const graphEnum = subgraphToGraphEnum.get(subgraphName);
    if (!graphEnum) {
      continue;
    }
    for (const [typeName, formats] of collected.objects) {
      let byFormat = objectTags.get(typeName);
      if (!byFormat) {
        byFormat = new Map();
        objectTags.set(typeName, byFormat);
      }
      for (const format of formats) {
        let graphs = byFormat.get(format);
        if (!graphs) {
          graphs = new Set();
          byFormat.set(format, graphs);
        }
        graphs.add(graphEnum);
      }
    }
    for (const [fieldName, formats] of collected.queryFields) {
      let byFormat = queryFieldTags.get(fieldName);
      if (!byFormat) {
        byFormat = new Map();
        queryFieldTags.set(fieldName, byFormat);
      }
      for (const format of formats) {
        let graphs = byFormat.get(format);
        if (!graphs) {
          graphs = new Set();
          byFormat.set(format, graphs);
        }
        graphs.add(graphEnum);
      }
    }
  }

  if (objectTags.size === 0 && queryFieldTags.size === 0) {
    return supergraphSdl;
  }

  let stampedAny = false;

  let nextDoc = visit(document, {
    ObjectTypeDefinition(node) {
      const typeFormats = objectTags.get(node.name.value);
      const nextDirectives = node.directives ? [...node.directives] : [];
      let typeChanged = false;
      if (typeFormats) {
        for (const [format, graphs] of typeFormats) {
          nextDirectives.push(buildCacheTagJoinDirective([...graphs], format));
          typeChanged = true;
          stampedAny = true;
        }
      }

      let nextFields = node.fields;
      let fieldsChanged = false;
      if (node.name.value === supergraphQueryTypeName && queryFieldTags.size > 0 && node.fields) {
        nextFields = node.fields.map(field => {
          const fieldFormats = queryFieldTags.get(field.name.value);
          if (!fieldFormats) {
            return field;
          }
          const fieldDirectives = field.directives ? [...field.directives] : [];
          for (const [format, graphs] of fieldFormats) {
            fieldDirectives.push(buildCacheTagJoinDirective([...graphs], format));
            fieldsChanged = true;
            stampedAny = true;
          }
          return { ...field, directives: fieldDirectives };
        });
      }

      if (!typeChanged && !fieldsChanged) {
        return undefined;
      }
      return {
        ...node,
        directives: nextDirectives,
        fields: nextFields,
      };
    },
  });

  if (!stampedAny) {
    return supergraphSdl;
  }

  let schemaUpdated = false;
  nextDoc = visit(nextDoc, {
    SchemaDefinition(node) {
      if (schemaUpdated) {
        return undefined;
      }
      schemaUpdated = true;
      return {
        ...node,
        directives: ensureCacheTagSupergraphLinks(node.directives),
      };
    },
    SchemaExtension(node) {
      if (schemaUpdated) {
        return undefined;
      }
      schemaUpdated = true;
      return {
        ...node,
        directives: ensureCacheTagSupergraphLinks(node.directives),
      };
    },
  });

  const hasJoinDirectiveDef = nextDoc.definitions.some(
    d => d.kind === Kind.DIRECTIVE_DEFINITION && d.name.value === 'join__directive',
  );
  const hasJoinDirectiveArgs = nextDoc.definitions.some(
    d => d.kind === Kind.SCALAR_TYPE_DEFINITION && d.name.value === 'join__DirectiveArguments',
  );
  if (!hasJoinDirectiveDef || !hasJoinDirectiveArgs) {
    const extras = parse(JOIN_DIRECTIVE_DEFS, { noLocation: true }).definitions.filter(def => {
      if (def.kind === Kind.DIRECTIVE_DEFINITION && def.name.value === 'join__directive') {
        return !hasJoinDirectiveDef;
      }
      if (
        def.kind === Kind.SCALAR_TYPE_DEFINITION &&
        def.name.value === 'join__DirectiveArguments'
      ) {
        return !hasJoinDirectiveArgs;
      }
      return false;
    });
    if (extras.length > 0) {
      nextDoc = {
        ...nextDoc,
        definitions: [...nextDoc.definitions, ...extras],
      };
    }
  }

  return print(nextDoc).trim();
}

function buildCacheTagJoinDirective(graphs: string[], format: string): ConstDirectiveNode {
  const argsNode = astFromValueUntyped(prepareJoinDirectiveArgs({ format })) as ConstValueNode;
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'join__directive' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'graphs' },
        value: {
          kind: Kind.LIST,
          values: graphs.map(g => ({ kind: Kind.ENUM, value: g })),
        },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'name' },
        value: { kind: Kind.STRING, value: 'cacheTag' },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'args' },
        value: argsNode,
      },
    ],
  };
}

function ensureCacheTagSupergraphLinks(
  directives: readonly ConstDirectiveNode[] | undefined,
): ConstDirectiveNode[] {
  let hasCacheTagLink = false;
  const next = (directives || []).map(dir => {
    if (dir.name.value !== 'link') {
      return dir;
    }
    const url = getStringArg(dir, 'url');
    if (
      url === CACHE_TAG_SUPERGRAPH_SPEC ||
      url?.startsWith('https://specs.apollo.dev/cacheTag/')
    ) {
      hasCacheTagLink = true;
      return dir;
    }
    if (url?.startsWith('https://specs.apollo.dev/join/') && url !== JOIN_V05) {
      const joinUrlArg: ConstArgumentNode = {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'url' },
        value: { kind: Kind.STRING, value: JOIN_V05 },
      };
      return {
        ...dir,
        arguments: (dir.arguments || []).map(arg => (arg.name.value === 'url' ? joinUrlArg : arg)),
      };
    }
    return dir;
  });

  if (!hasCacheTagLink) {
    const cacheTagLink: ConstDirectiveNode = {
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'url' },
          value: { kind: Kind.STRING, value: CACHE_TAG_SUPERGRAPH_SPEC },
        },
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'for' },
          value: { kind: Kind.ENUM, value: 'EXECUTION' },
        },
      ],
    };
    const lastLinkIndex = next.reduce(
      (last, dir, idx) => (dir.name.value === 'link' ? idx : last),
      -1,
    );
    if (lastLinkIndex >= 0) {
      next.splice(lastLinkIndex + 1, 0, cacheTagLink);
    } else {
      next.push(cacheTagLink);
    }
  }

  return next;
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
