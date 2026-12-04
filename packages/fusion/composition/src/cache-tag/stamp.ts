import type { GraphQLError } from 'graphql';
import { Kind, parse, print, visit } from 'graphql';
import {
  cacheTagError,
  getQueryTypeName,
  parseCacheTagFormat,
  type CollectedSubgraphCacheTags,
} from './format.js';
import {
  buildCacheTagJoinDirective,
  CACHE_TAG_SUPERGRAPH_SPEC,
  ensureCacheTagSupergraphLinks,
  JOIN_DIRECTIVE_DEFS,
  readJoinGraphMaps,
} from './stamp-ast.js';
import { buildSubgraphIndex, validateFieldArgPathIsLeaf } from './subgraph-index.js';

export { CACHE_TAG_SUPERGRAPH_SPEC };

export interface StampCacheTagsResult {
  supergraphSdl: string;
  errors: GraphQLError[];
}

/**
 * Stamp collected Federation v2.12 `@cacheTag` directives onto the composed
 * supergraph using the canonical `@join__directive(graphs:, name: "cacheTag", args: { format })`
 * form and `@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)`.
 *
 * Validates that every `$args` placeholder on a merged Query field still resolves
 * against the composed supergraph field arguments before stamping.
 */
export function stampCacheTagsOnSupergraph(
  supergraphSdl: string,
  collectedBySubgraph: Map<string, CollectedSubgraphCacheTags>,
): StampCacheTagsResult {
  if (collectedBySubgraph.size === 0) {
    return { supergraphSdl, errors: [] };
  }

  const document = parse(supergraphSdl, { noLocation: true });
  const { subgraphToGraphEnum, graphEnumToSubgraph } = readJoinGraphMaps(document);
  const supergraphQueryTypeName = getQueryTypeName(document);
  const supergraphIndex = buildSubgraphIndex(document, new Set());
  const errors: GraphQLError[] = [];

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
    return { supergraphSdl, errors: [] };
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
            const parsed = parseCacheTagFormat(format);
            let missingArg = false;
            if (parsed.ok) {
              for (const placeholder of parsed.placeholders) {
                if (placeholder.root !== '$args') {
                  continue;
                }
                const issue = validateFieldArgPathIsLeaf(supergraphIndex, field, placeholder.path);
                if (issue) {
                  missingArg = true;
                  const subgraphLabel = [...graphs]
                    .map(g => graphEnumToSubgraph.get(g) ?? g)
                    .join(', ');
                  errors.push(
                    cacheTagError(
                      subgraphLabel,
                      `Invalid @cacheTag(format: "${format}") on composed field "${supergraphQueryTypeName}.${field.name.value}": "{${placeholder.raw}}" ${issue}`,
                    ),
                  );
                }
              }
            }
            if (missingArg) {
              continue;
            }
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

  if (errors.length > 0) {
    return { supergraphSdl, errors };
  }

  if (!stampedAny) {
    return { supergraphSdl, errors: [] };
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

  return { supergraphSdl: print(nextDoc).trim(), errors: [] };
}
