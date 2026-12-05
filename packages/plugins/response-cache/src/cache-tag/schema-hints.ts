import type { GraphQLObjectType, GraphQLSchema } from 'graphql';
import { getNamedType, isInterfaceType, isObjectType, isUnionType } from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { parseCacheTagTemplate, type ParsedCacheTagTemplate } from './template.js';

export interface SchemaCacheTagHints {
  hasAnyTags: boolean;
  hasAnyObjectTags: boolean;
  hasAnyKeyPlaceholders: boolean;
  queryFields: Map<string, ParsedCacheTagTemplate[]>;
  objectTypes: Map<string, ParsedCacheTagTemplate[]>;
  staticTagsByReturnField: Map<string, string[]>;
}

const schemaCacheTagCache = new WeakMap<GraphQLSchema, SchemaCacheTagHints>();

function addFormatsFromNode(
  node: Parameters<typeof getDirectiveExtensions>[0],
  targetMap: Map<string, Map<string, ParsedCacheTagTemplate>>,
  key: string,
) {
  const dirs = getDirectiveExtensions<{ cacheTag?: { format?: unknown } }>(node);
  const annotations = dirs?.cacheTag;
  if (!annotations?.length) {
    return;
  }
  let byFormat = targetMap.get(key);
  for (const annotation of annotations) {
    if (typeof annotation?.format !== 'string') {
      continue;
    }
    const parsed = parseCacheTagTemplate(annotation.format);
    if (!parsed) {
      continue;
    }
    if (!byFormat) {
      byFormat = new Map();
      targetMap.set(key, byFormat);
    }
    if (!byFormat.has(parsed.format)) {
      byFormat.set(parsed.format, parsed);
    }
  }
}

export function getSchemaCacheTagHints(schema: GraphQLSchema): SchemaCacheTagHints {
  const cached = schemaCacheTagCache.get(schema);
  if (cached) {
    return cached;
  }

  const queryFieldsByFormat = new Map<string, Map<string, ParsedCacheTagTemplate>>();
  const objectTypesByFormat = new Map<string, Map<string, ParsedCacheTagTemplate>>();

  const collectFromSchema = (targetSchema: GraphQLSchema) => {
    const queryType = targetSchema.getQueryType();
    if (queryType) {
      for (const [fieldName, field] of Object.entries(queryType.getFields())) {
        addFormatsFromNode(field, queryFieldsByFormat, fieldName);
      }
    }
    for (const type of Object.values(targetSchema.getTypeMap())) {
      if (type.name.startsWith('__') || !isObjectType(type)) {
        continue;
      }
      addFormatsFromNode(type, objectTypesByFormat, type.name);
    }
  };

  collectFromSchema(schema);

  // Stitched supergraph schemas preserve every subgraph's reconstituted @cacheTag
  // directives on each subschema even when multiple subgraphs declare distinct
  // repeatable formats on the same entity type.
  const stitchingInfo = schema.extensions?.stitchingInfo as
    { subschemaMap?: Map<unknown, { schema?: GraphQLSchema }> } | undefined;
  if (stitchingInfo?.subschemaMap) {
    for (const subschema of stitchingInfo.subschemaMap.values()) {
      if (subschema?.schema) {
        collectFromSchema(subschema.schema);
      }
    }
  }

  const queryFields = new Map<string, ParsedCacheTagTemplate[]>();
  for (const [fieldName, byFormat] of queryFieldsByFormat) {
    queryFields.set(fieldName, [...byFormat.values()]);
  }

  let hasAnyKeyPlaceholders = false;
  const objectTypes = new Map<string, ParsedCacheTagTemplate[]>();
  for (const [typeName, byFormat] of objectTypesByFormat) {
    const templates = [...byFormat.values()];
    if (templates.some(t => t.hasKeyPlaceholders)) {
      hasAnyKeyPlaceholders = true;
    }
    objectTypes.set(typeName, templates);
  }

  const staticTagsByReturnField = new Map<string, string[]>();
  if (objectTypes.size > 0) {
    for (const type of Object.values(schema.getTypeMap())) {
      if (type.name.startsWith('__') || !isObjectType(type)) {
        continue;
      }
      for (const [fieldName, field] of Object.entries(type.getFields())) {
        const namedReturn = getNamedType(field.type);
        const concreteTypes: readonly GraphQLObjectType[] = isObjectType(namedReturn)
          ? [namedReturn]
          : isInterfaceType(namedReturn) || isUnionType(namedReturn)
            ? schema.getPossibleTypes(namedReturn)
            : [];
        const staticTags = new Set<string>();
        for (const concrete of concreteTypes) {
          const templates = objectTypes.get(concrete.name);
          if (!templates) {
            continue;
          }
          for (const template of templates) {
            if (!template.hasKeyPlaceholders && !template.hasArgsPlaceholders) {
              staticTags.add(template.format);
            }
          }
        }
        if (staticTags.size > 0) {
          staticTagsByReturnField.set(`${type.name}.${fieldName}`, [...staticTags]);
        }
      }
    }
  }

  const hints: SchemaCacheTagHints = {
    hasAnyTags: queryFields.size > 0 || objectTypes.size > 0,
    hasAnyObjectTags: objectTypes.size > 0,
    hasAnyKeyPlaceholders,
    queryFields,
    objectTypes,
    staticTagsByReturnField,
  };
  schemaCacheTagCache.set(schema, hints);
  return hints;
}
