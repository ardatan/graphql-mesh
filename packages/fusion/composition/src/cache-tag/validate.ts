import type {
  ConstDirectiveNode,
  DocumentNode,
  GraphQLError,
  ObjectTypeDefinitionNode,
  ObjectTypeExtensionNode,
} from 'graphql';
import { Kind } from 'graphql';
import { cacheTagError, parseCacheTagFormat, type CollectedSubgraphCacheTags } from './format.js';
import {
  buildSubgraphIndex,
  selectionSetContainsPath,
  validateFieldArgPathIsLeaf,
  validateObjectFieldPathIsLeaf,
} from './subgraph-index.js';
import { reportDisallowedCacheTagLocations } from './validate-locations.js';

function extractAndValidateFormatArg(
  directive: ConstDirectiveNode,
  subgraphName: string,
  targetLabel: string,
  errors: GraphQLError[],
): string | undefined {
  for (const arg of directive.arguments || []) {
    if (arg.name.value !== 'format') {
      errors.push(
        cacheTagError(
          subgraphName,
          `Unknown argument "${arg.name.value}" on @cacheTag at ${targetLabel}`,
        ),
      );
      return undefined;
    }
  }
  const formatArgs = (directive.arguments || []).filter(a => a.name.value === 'format');
  if (formatArgs.length === 0) {
    errors.push(
      cacheTagError(
        subgraphName,
        `Missing required argument "format" on @cacheTag at ${targetLabel}`,
      ),
    );
    return undefined;
  }
  if (formatArgs.length > 1) {
    errors.push(
      cacheTagError(subgraphName, `Duplicate argument "format" on @cacheTag at ${targetLabel}`),
    );
    return undefined;
  }
  const formatArg = formatArgs[0];
  if (formatArg.value.kind !== Kind.STRING) {
    errors.push(
      cacheTagError(
        subgraphName,
        `Argument "format" on @cacheTag at ${targetLabel} must be a non-null String`,
      ),
    );
    return undefined;
  }
  return formatArg.value.value;
}

export function validateSubgraphCacheTags(
  subgraphName: string,
  doc: DocumentNode,
  cacheTagLocalNames: Set<string>,
  keyLocalNames: Set<string>,
  errors: GraphQLError[],
): CollectedSubgraphCacheTags {
  const subgraphIndex = buildSubgraphIndex(doc, keyLocalNames);
  const collected: CollectedSubgraphCacheTags = {
    objects: new Map(),
    queryFields: new Map(),
  };

  const validateObjectNode = (node: ObjectTypeDefinitionNode | ObjectTypeExtensionNode) => {
    const typeName = node.name.value;
    const objectInfo = subgraphIndex.objects.get(typeName);
    for (const dir of node.directives || []) {
      if (!cacheTagLocalNames.has(dir.name.value)) {
        continue;
      }
      const format = extractAndValidateFormatArg(
        dir,
        subgraphName,
        `object type "${typeName}"`,
        errors,
      );
      if (format == null) {
        continue;
      }
      if (!objectInfo || objectInfo.resolvableKeys.length === 0) {
        errors.push(
          cacheTagError(
            subgraphName,
            `@cacheTag on object type "${typeName}" requires at least one resolvable @key directive`,
          ),
        );
        continue;
      }
      const parsed = parseCacheTagFormat(format);
      if (!parsed.ok) {
        errors.push(
          cacheTagError(
            subgraphName,
            `Invalid @cacheTag(format: "${format}") on object type "${typeName}": ${parsed.error}`,
          ),
        );
        continue;
      }
      let valid = true;
      for (const placeholder of parsed.placeholders) {
        if (placeholder.root !== '$key') {
          errors.push(
            cacheTagError(
              subgraphName,
              `Invalid @cacheTag(format: "${format}") on object type "${typeName}": placeholder "{${placeholder.raw}}" is not allowed on object types; use "$key.<field>"`,
            ),
          );
          valid = false;
          continue;
        }
        const inAllKeys = objectInfo.resolvableKeys.every(selSet =>
          selectionSetContainsPath(selSet, placeholder.path),
        );
        if (!inAllKeys) {
          errors.push(
            cacheTagError(
              subgraphName,
              `Invalid @cacheTag(format: "${format}") on object type "${typeName}": "{${placeholder.raw}}" must be selected in every resolvable @key directive`,
            ),
          );
          valid = false;
          continue;
        }
        const leafIssue = validateObjectFieldPathIsLeaf(subgraphIndex, typeName, placeholder.path);
        if (leafIssue) {
          errors.push(
            cacheTagError(
              subgraphName,
              `Invalid @cacheTag(format: "${format}") on object type "${typeName}": "{${placeholder.raw}}" ${leafIssue}`,
            ),
          );
          valid = false;
        }
      }
      if (valid) {
        let formats = collected.objects.get(typeName);
        if (!formats) {
          formats = new Set();
          collected.objects.set(typeName, formats);
        }
        formats.add(format);
      }
    }

    for (const field of node.fields || []) {
      const fieldName = field.name.value;
      for (const dir of field.directives || []) {
        if (!cacheTagLocalNames.has(dir.name.value)) {
          continue;
        }
        if (typeName !== subgraphIndex.queryTypeName) {
          errors.push(
            cacheTagError(
              subgraphName,
              `@cacheTag on field "${typeName}.${fieldName}" is only valid on root query fields`,
            ),
          );
          continue;
        }
        const format = extractAndValidateFormatArg(
          dir,
          subgraphName,
          `field "${typeName}.${fieldName}"`,
          errors,
        );
        if (format == null) {
          continue;
        }
        const parsed = parseCacheTagFormat(format);
        if (!parsed.ok) {
          errors.push(
            cacheTagError(
              subgraphName,
              `Invalid @cacheTag(format: "${format}") on field "${typeName}.${fieldName}": ${parsed.error}`,
            ),
          );
          continue;
        }
        let valid = true;
        for (const placeholder of parsed.placeholders) {
          if (placeholder.root !== '$args') {
            errors.push(
              cacheTagError(
                subgraphName,
                `Invalid @cacheTag(format: "${format}") on field "${typeName}.${fieldName}": placeholder "{${placeholder.raw}}" is not allowed on fields; use "$args.<argument>"`,
              ),
            );
            valid = false;
            continue;
          }
          const leafIssue = validateFieldArgPathIsLeaf(subgraphIndex, field, placeholder.path);
          if (leafIssue) {
            errors.push(
              cacheTagError(
                subgraphName,
                `Invalid @cacheTag(format: "${format}") on field "${typeName}.${fieldName}": "{${placeholder.raw}}" ${leafIssue}`,
              ),
            );
            valid = false;
          }
        }
        if (valid) {
          let formats = collected.queryFields.get(fieldName);
          if (!formats) {
            formats = new Set();
            collected.queryFields.set(fieldName, formats);
          }
          formats.add(format);
        }
      }
    }
  };

  for (const def of doc.definitions) {
    if (def.kind === Kind.OBJECT_TYPE_DEFINITION || def.kind === Kind.OBJECT_TYPE_EXTENSION) {
      validateObjectNode(def);
    }
  }

  reportDisallowedCacheTagLocations(subgraphName, doc, cacheTagLocalNames, errors);

  return collected;
}
