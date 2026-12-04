import type {
  ConstArgumentNode,
  ConstDirectiveNode,
  ConstValueNode,
  DocumentNode,
  EnumTypeDefinitionNode,
  FieldDefinitionNode,
  InputValueDefinitionNode,
  ObjectTypeDefinitionNode,
  ObjectTypeExtensionNode,
  OperationDefinitionNode,
  SelectionSetNode,
  TypeNode,
} from 'graphql';
import { GraphQLError, Kind, parse, print, visit } from 'graphql';
import { isMeshSpecLinkUrl, parseMeshSpecUrl } from '@graphql-mesh/utils';
import { astFromValueUntyped } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { prepareJoinDirectiveArgs } from './ast-from-value-block.js';
import {
  getMaxSupportedFederationVersion,
  MAX_ACCEPTED_FEDERATION_LINK_VERSION,
} from './clamp-federation-link-version.js';

const FEDERATION_LINK_URL_REGEX = /^https:\/\/specs\.apollo\.dev\/federation\/v(\d+)\.(\d+)$/;
const CACHE_TAG_MIN_FEDERATION_VERSION = { major: 2, minor: 12 };
export const CACHE_TAG_SUPERGRAPH_SPEC = 'https://specs.apollo.dev/cacheTag/v0.1';
const JOIN_V05 = 'https://specs.apollo.dev/join/v0.5';

const BUILTIN_SCALARS = new Set(['ID', 'String', 'Int', 'Float', 'Boolean']);

const JOIN_DIRECTIVE_DEFS = /* GraphQL */ `
  directive @join__directive(
    graphs: [join__Graph!]
    name: String!
    args: join__DirectiveArguments
  ) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION
  scalar join__DirectiveArguments
`;

export interface CacheTagPlaceholder {
  root: '$args' | '$key';
  path: string[];
  raw: string;
}

export interface ParseCacheTagFormatResult {
  ok: boolean;
  placeholders: CacheTagPlaceholder[];
  error?: string;
}

export interface CollectedSubgraphCacheTags {
  objects: Map<string, Set<string>>;
  queryFields: Map<string, Set<string>>;
}

interface FederationVersion {
  major: number;
  minor: number;
}

function parseFederationLinkVersion(url: string): FederationVersion | undefined {
  const match = FEDERATION_LINK_URL_REGEX.exec(url);
  if (!match) {
    return undefined;
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

function isAtLeastVersion(version: FederationVersion, min: FederationVersion): boolean {
  return version.major > min.major || (version.major === min.major && version.minor >= min.minor);
}

function isHigherVersion(a: FederationVersion, b: FederationVersion): boolean {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

const PLACEHOLDER_EXPR_REGEX =
  /^(\$args|\$key)\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

export function parseCacheTagFormat(format: string): ParseCacheTagFormatResult {
  if (format.length === 0) {
    return { ok: false, placeholders: [], error: 'format must be a non-empty string' };
  }
  const placeholders: CacheTagPlaceholder[] = [];
  let i = 0;
  while (i < format.length) {
    const ch = format[i];
    if (ch === '{') {
      const end = format.indexOf('}', i + 1);
      if (end === -1) {
        return {
          ok: false,
          placeholders: [],
          error: `unclosed placeholder starting at index ${i}`,
        };
      }
      const raw = format.slice(i + 1, end);
      if (raw.includes('{')) {
        return {
          ok: false,
          placeholders: [],
          error: `unexpected nested "{" inside placeholder "{${raw}}"`,
        };
      }
      const match = PLACEHOLDER_EXPR_REGEX.exec(raw);
      if (!match) {
        return {
          ok: false,
          placeholders: [],
          error: `invalid placeholder "{${raw}}"; expected "{$args.<path>}" or "{$key.<path>}"`,
        };
      }
      placeholders.push({
        root: match[1] as '$args' | '$key',
        path: match[2].split('.'),
        raw,
      });
      i = end + 1;
      continue;
    }
    if (ch === '}') {
      return { ok: false, placeholders: [], error: `unexpected "}" at index ${i}` };
    }
    i++;
  }
  return { ok: true, placeholders };
}

function cacheTagError(subgraphName: string, message: string, code = 'INVALID_CACHE_TAG') {
  return new GraphQLError(`[${subgraphName}] ${message}`, {
    extensions: { code, subgraphName },
  });
}

/**
 * Collect and validate Federation v2.12+ `@cacheTag` directives before running
 * Guild composition (which currently supports up to Federation v2.9).
 *
 * Subgraphs linking `federation/v2.12` through `MAX_ACCEPTED_FEDERATION_LINK_VERSION`
 * have `@cacheTag` validated, recorded per subgraph, and stripped from the copy
 * handed to Guild so `clampFederationLinkVersions` can downgrade the link to Guild's
 * maximum without failing on the unknown `@cacheTag` import. Subgraphs below v2.12
 * or above the Mesh ceiling are left untouched so Guild reports its usual errors.
 *
 * Also rejects `@cacheTag` imported from Mesh `cache/v0.1` or `core/v0.1` links so
 * `@cacheTag` stays strictly in Federation v2.12+.
 */
export function collectCacheTagsBeforeGuild(annotatedSubgraphs: ServiceDefinition[]): {
  subgraphs: ServiceDefinition[];
  collectedBySubgraph: Map<string, CollectedSubgraphCacheTags>;
  errors: GraphQLError[];
} {
  const errors: GraphQLError[] = [];
  const collectedBySubgraph = new Map<string, CollectedSubgraphCacheTags>();
  const guildMax = getMaxSupportedFederationVersion();
  const guildSupportsV212 = isAtLeastVersion(guildMax, CACHE_TAG_MIN_FEDERATION_VERSION);

  const subgraphs = annotatedSubgraphs.map(subgraph => {
    const doc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    // Reject @cacheTag mistakenly imported from Mesh cache/v0.1 or core/v0.1.
    for (const def of doc.definitions) {
      if (def.kind !== Kind.SCHEMA_DEFINITION && def.kind !== Kind.SCHEMA_EXTENSION) {
        continue;
      }
      for (const dir of def.directives || []) {
        if (dir.name.value !== 'link') {
          continue;
        }
        const url = getStringArg(dir, 'url');
        if (!url || !isMeshSpecLinkUrl(url)) {
          continue;
        }
        const parsedMesh = parseMeshSpecUrl(url);
        if (!parsedMesh || (parsedMesh.name !== 'cache' && parsedMesh.name !== 'core')) {
          continue;
        }
        if (findImportedLocalName(dir, '@cacheTag') != null) {
          errors.push(
            cacheTagError(
              subgraph.name,
              `@cacheTag is a Federation v2.12 directive and must be imported from https://specs.apollo.dev/federation/v2.12 (or later), not ${url}`,
            ),
          );
        }
      }
    }

    if (guildSupportsV212) {
      return subgraph;
    }

    const cacheTagLocalNames = new Set<string>();
    const keyLocalNames = new Set<string>();
    let hasEligibleFederationLink = false;
    let hasCacheTagImport = false;

    for (const def of doc.definitions) {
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
        const version = parseFederationLinkVersion(url);
        if (
          !version ||
          !isAtLeastVersion(version, CACHE_TAG_MIN_FEDERATION_VERSION) ||
          isHigherVersion(version, MAX_ACCEPTED_FEDERATION_LINK_VERSION)
        ) {
          continue;
        }
        hasEligibleFederationLink = true;
        const ns = getStringArg(dir, 'as') || 'federation';
        cacheTagLocalNames.add(`${ns}__cacheTag`);
        keyLocalNames.add(`${ns}__key`);

        const importedCacheTag = findImportedLocalName(dir, '@cacheTag');
        if (importedCacheTag) {
          hasCacheTagImport = true;
          cacheTagLocalNames.add(importedCacheTag);
        }
        const importedKey = findImportedLocalName(dir, '@key');
        if (importedKey) {
          keyLocalNames.add(importedKey);
        }
      }
    }

    if (!hasEligibleFederationLink) {
      return subgraph;
    }

    let hasCacheTagUsageOrDef = hasCacheTagImport;
    if (!hasCacheTagUsageOrDef) {
      visit(doc, {
        Directive(node) {
          if (cacheTagLocalNames.has(node.name.value)) {
            hasCacheTagUsageOrDef = true;
          }
        },
        DirectiveDefinition(node) {
          if (cacheTagLocalNames.has(node.name.value)) {
            hasCacheTagUsageOrDef = true;
          }
        },
      });
    }

    if (!hasCacheTagUsageOrDef) {
      return subgraph;
    }

    const subgraphIndex = buildSubgraphIndex(doc, keyLocalNames);
    const collected: CollectedSubgraphCacheTags = {
      objects: new Map(),
      queryFields: new Map(),
    };

    const validateAndCollectOnObject = (
      node: ObjectTypeDefinitionNode | ObjectTypeExtensionNode,
    ) => {
      const typeName = node.name.value;
      const objectInfo = subgraphIndex.objects.get(typeName);
      for (const dir of node.directives || []) {
        if (!cacheTagLocalNames.has(dir.name.value)) {
          continue;
        }
        const format = extractAndValidateFormatArg(
          dir,
          subgraph.name,
          `object type "${typeName}"`,
          errors,
        );
        if (format == null) {
          continue;
        }
        if (!objectInfo || objectInfo.resolvableKeys.length === 0) {
          errors.push(
            cacheTagError(
              subgraph.name,
              `@cacheTag on object type "${typeName}" requires at least one resolvable @key directive`,
            ),
          );
          continue;
        }
        const parsed = parseCacheTagFormat(format);
        if (!parsed.ok) {
          errors.push(
            cacheTagError(
              subgraph.name,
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
                subgraph.name,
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
                subgraph.name,
                `Invalid @cacheTag(format: "${format}") on object type "${typeName}": "{${placeholder.raw}}" must be selected in every resolvable @key directive`,
              ),
            );
            valid = false;
            continue;
          }
          const leafIssue = validateObjectFieldPathIsLeaf(
            subgraphIndex,
            typeName,
            placeholder.path,
          );
          if (leafIssue) {
            errors.push(
              cacheTagError(
                subgraph.name,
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
                subgraph.name,
                `@cacheTag on field "${typeName}.${fieldName}" is only valid on root query fields`,
              ),
            );
            continue;
          }
          const format = extractAndValidateFormatArg(
            dir,
            subgraph.name,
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
                subgraph.name,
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
                  subgraph.name,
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
                  subgraph.name,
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

    const reportInvalidLocation = (
      locationLabel: string,
      directives?: readonly ConstDirectiveNode[],
    ) => {
      for (const dir of directives || []) {
        if (cacheTagLocalNames.has(dir.name.value)) {
          errors.push(
            cacheTagError(
              subgraph.name,
              `@cacheTag on ${locationLabel} is not allowed; @cacheTag is only valid on root query fields and resolvable entity object types`,
            ),
          );
        }
      }
    };

    for (const def of doc.definitions) {
      switch (def.kind) {
        case Kind.OBJECT_TYPE_DEFINITION:
        case Kind.OBJECT_TYPE_EXTENSION:
          validateAndCollectOnObject(def);
          for (const field of def.fields || []) {
            for (const arg of field.arguments || []) {
              reportInvalidLocation(
                `argument "${def.name.value}.${field.name.value}(${arg.name.value}:)"`,
                arg.directives,
              );
            }
          }
          break;
        case Kind.INTERFACE_TYPE_DEFINITION:
        case Kind.INTERFACE_TYPE_EXTENSION:
          reportInvalidLocation(`interface "${def.name.value}"`, def.directives);
          for (const field of def.fields || []) {
            reportInvalidLocation(
              `interface field "${def.name.value}.${field.name.value}"`,
              field.directives,
            );
            for (const arg of field.arguments || []) {
              reportInvalidLocation(
                `argument "${def.name.value}.${field.name.value}(${arg.name.value}:)"`,
                arg.directives,
              );
            }
          }
          break;
        case Kind.UNION_TYPE_DEFINITION:
        case Kind.UNION_TYPE_EXTENSION:
          reportInvalidLocation(`union "${def.name.value}"`, def.directives);
          break;
        case Kind.ENUM_TYPE_DEFINITION:
        case Kind.ENUM_TYPE_EXTENSION:
          reportInvalidLocation(`enum "${def.name.value}"`, def.directives);
          for (const val of def.values || []) {
            reportInvalidLocation(
              `enum value "${def.name.value}.${val.name.value}"`,
              val.directives,
            );
          }
          break;
        case Kind.SCALAR_TYPE_DEFINITION:
        case Kind.SCALAR_TYPE_EXTENSION:
          reportInvalidLocation(`scalar "${def.name.value}"`, def.directives);
          break;
        case Kind.INPUT_OBJECT_TYPE_DEFINITION:
        case Kind.INPUT_OBJECT_TYPE_EXTENSION:
          reportInvalidLocation(`input object "${def.name.value}"`, def.directives);
          for (const field of def.fields || []) {
            reportInvalidLocation(
              `input field "${def.name.value}.${field.name.value}"`,
              field.directives,
            );
          }
          break;
        case Kind.SCHEMA_DEFINITION:
        case Kind.SCHEMA_EXTENSION:
          reportInvalidLocation('schema', def.directives);
          break;
      }
    }

    if (collected.objects.size > 0 || collected.queryFields.size > 0) {
      collectedBySubgraph.set(subgraph.name, collected);
    }

    const strippedDoc = stripCacheTagFromSubgraphDoc(doc, cacheTagLocalNames);
    return {
      ...subgraph,
      typeDefs: strippedDoc,
    };
  });

  return { subgraphs, collectedBySubgraph, errors };
}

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

  // Ensure @link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION),
  // @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION),
  // and join__directive + join__DirectiveArguments definitions.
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

interface SubgraphObjectInfo {
  fields: Map<string, FieldDefinitionNode>;
  resolvableKeys: SelectionSetNode[];
}

interface SubgraphIndex {
  queryTypeName: string;
  objects: Map<string, SubgraphObjectInfo>;
  inputObjects: Map<string, Map<string, InputValueDefinitionNode>>;
  scalars: Set<string>;
  enums: Set<string>;
}

function getQueryTypeName(doc: DocumentNode): string {
  for (const def of doc.definitions) {
    if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      const queryOp = def.operationTypes?.find(op => op.operation === 'query');
      if (queryOp) {
        return queryOp.type.name.value;
      }
    }
  }
  return 'Query';
}

function buildSubgraphIndex(doc: DocumentNode, keyLocalNames: Set<string>): SubgraphIndex {
  const queryTypeName = getQueryTypeName(doc);
  const objects = new Map<string, SubgraphObjectInfo>();
  const inputObjects = new Map<string, Map<string, InputValueDefinitionNode>>();
  const scalars = new Set<string>(BUILTIN_SCALARS);
  const enums = new Set<string>();

  for (const def of doc.definitions) {
    switch (def.kind) {
      case Kind.OBJECT_TYPE_DEFINITION:
      case Kind.OBJECT_TYPE_EXTENSION: {
        let info = objects.get(def.name.value);
        if (!info) {
          info = { fields: new Map(), resolvableKeys: [] };
          objects.set(def.name.value, info);
        }
        for (const field of def.fields || []) {
          info.fields.set(field.name.value, field);
        }
        for (const dir of def.directives || []) {
          if (!keyLocalNames.has(dir.name.value)) {
            continue;
          }
          const resolvableArg = dir.arguments?.find(a => a.name.value === 'resolvable');
          if (resolvableArg?.value.kind === Kind.BOOLEAN && resolvableArg.value.value === false) {
            continue;
          }
          const fieldsStr = getStringArg(dir, 'fields');
          if (!fieldsStr) {
            continue;
          }
          const parsedSelSet = parseFieldSet(fieldsStr);
          if (parsedSelSet) {
            info.resolvableKeys.push(parsedSelSet);
          }
        }
        break;
      }
      case Kind.INPUT_OBJECT_TYPE_DEFINITION:
      case Kind.INPUT_OBJECT_TYPE_EXTENSION: {
        let fields = inputObjects.get(def.name.value);
        if (!fields) {
          fields = new Map();
          inputObjects.set(def.name.value, fields);
        }
        for (const field of def.fields || []) {
          fields.set(field.name.value, field);
        }
        break;
      }
      case Kind.SCALAR_TYPE_DEFINITION:
      case Kind.SCALAR_TYPE_EXTENSION:
        scalars.add(def.name.value);
        break;
      case Kind.ENUM_TYPE_DEFINITION:
      case Kind.ENUM_TYPE_EXTENSION:
        enums.add(def.name.value);
        break;
    }
  }

  return { queryTypeName, objects, inputObjects, scalars, enums };
}

function parseFieldSet(fieldsStr: string): SelectionSetNode | undefined {
  try {
    const doc = parse(`{ ${fieldsStr} }`, { noLocation: true });
    const op = doc.definitions[0] as OperationDefinitionNode | undefined;
    if (op?.kind === Kind.OPERATION_DEFINITION) {
      return op.selectionSet;
    }
  } catch {
    // Let Guild report invalid @key(fields:) syntax.
  }
  return undefined;
}

function selectionSetContainsPath(
  selectionSet: SelectionSetNode,
  path: string[],
  index = 0,
): boolean {
  const segment = path[index];
  const isLast = index === path.length - 1;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD && selection.name.value === segment) {
      if (isLast) {
        return !selection.selectionSet;
      }
      if (
        selection.selectionSet &&
        selectionSetContainsPath(selection.selectionSet, path, index + 1)
      ) {
        return true;
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (selectionSetContainsPath(selection.selectionSet, path, index)) {
        return true;
      }
    }
  }
  return false;
}

function unwrapTypeNode(typeNode: TypeNode): { namedType: string; isList: boolean } {
  let current: TypeNode = typeNode;
  let isList = false;
  while (current.kind !== Kind.NAMED_TYPE) {
    if (current.kind === Kind.LIST_TYPE) {
      isList = true;
    }
    current = current.type;
  }
  return { namedType: current.name.value, isList };
}

function validateObjectFieldPathIsLeaf(
  index: SubgraphIndex,
  rootTypeName: string,
  path: string[],
): string | undefined {
  let currentTypeName = rootTypeName;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    const obj = index.objects.get(currentTypeName);
    const field = obj?.fields.get(seg);
    if (!field) {
      return `references unknown field "${seg}" on type "${currentTypeName}"`;
    }
    const { namedType, isList } = unwrapTypeNode(field.type);
    if (isList) {
      return `cannot traverse or interpolate list field "${currentTypeName}.${seg}"`;
    }
    if (i === path.length - 1) {
      if (!index.scalars.has(namedType) && !index.enums.has(namedType)) {
        return `must resolve to a scalar or enum type, got "${namedType}"`;
      }
      return undefined;
    }
    if (!index.objects.has(namedType)) {
      return `cannot traverse into non-object type "${namedType}" at "${seg}"`;
    }
    currentTypeName = namedType;
  }
  return undefined;
}

function validateFieldArgPathIsLeaf(
  index: SubgraphIndex,
  field: FieldDefinitionNode,
  path: string[],
): string | undefined {
  const rootArg = field.arguments?.find(arg => arg.name.value === path[0]);
  if (!rootArg) {
    return `references unknown argument "${path[0]}"`;
  }
  let currentType = unwrapTypeNode(rootArg.type);
  if (currentType.isList) {
    return `cannot traverse or interpolate list argument "${path[0]}"`;
  }
  for (let i = 1; i < path.length; i++) {
    const seg = path[i];
    const inputFields = index.inputObjects.get(currentType.namedType);
    if (!inputFields) {
      return `cannot traverse into non-input-object type "${currentType.namedType}" at "${seg}"`;
    }
    const inputField = inputFields.get(seg);
    if (!inputField) {
      return `references unknown input field "${seg}" on "${currentType.namedType}"`;
    }
    currentType = unwrapTypeNode(inputField.type);
    if (currentType.isList) {
      return `cannot traverse or interpolate list input field "${currentType.namedType}.${seg}"`;
    }
  }
  if (!index.scalars.has(currentType.namedType) && !index.enums.has(currentType.namedType)) {
    return `must resolve to a scalar or enum type, got "${currentType.namedType}"`;
  }
  return undefined;
}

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
  const formatArg = directive.arguments?.find(a => a.name.value === 'format');
  if (!formatArg) {
    errors.push(
      cacheTagError(
        subgraphName,
        `Missing required argument "format" on @cacheTag at ${targetLabel}`,
      ),
    );
    return undefined;
  }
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

function stripCacheTagFromSubgraphDoc(
  doc: DocumentNode,
  cacheTagLocalNames: Set<string>,
): DocumentNode {
  return visit(doc, {
    DirectiveDefinition(node) {
      if (cacheTagLocalNames.has(node.name.value)) {
        return null;
      }
      return undefined;
    },
    Directive(node) {
      if (cacheTagLocalNames.has(node.name.value)) {
        return null;
      }
      if (node.name.value === 'link') {
        const url = getStringArg(node as ConstDirectiveNode, 'url');
        if (url && FEDERATION_LINK_URL_REGEX.test(url)) {
          return removeCacheTagFromFederationLink(node as ConstDirectiveNode);
        }
      }
      return undefined;
    },
  });
}

function removeCacheTagFromFederationLink(directive: ConstDirectiveNode): ConstDirectiveNode {
  const importArg = directive.arguments?.find(a => a.name.value === 'import');
  if (!importArg) {
    return directive;
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const filtered = values.filter(v => {
    if (v.kind === Kind.STRING) {
      return v.value !== '@cacheTag' && v.value !== 'cacheTag';
    }
    if (v.kind === Kind.OBJECT) {
      const nameField = v.fields.find(f => f.name.value === 'name');
      const name = nameField?.value.kind === Kind.STRING ? nameField.value.value : undefined;
      return name !== '@cacheTag' && name !== 'cacheTag';
    }
    return true;
  });
  if (filtered.length === values.length) {
    return directive;
  }
  if (filtered.length === 0) {
    return {
      ...directive,
      arguments: (directive.arguments || []).filter(a => a.name.value !== 'import'),
    };
  }
  return {
    ...directive,
    arguments: (directive.arguments || []).map(arg =>
      arg.name.value === 'import'
        ? {
            ...arg,
            value: { kind: Kind.LIST, values: filtered },
          }
        : arg,
    ),
  };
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
    if (
      item.kind === Kind.STRING &&
      (item.value === canonicalName || item.value === bareCanonical)
    ) {
      return bareCanonical;
    }
    if (item.kind === Kind.OBJECT) {
      const nameField = item.fields.find(f => f.name.value === 'name');
      if (
        nameField?.value.kind !== Kind.STRING ||
        (nameField.value.value !== canonicalName && nameField.value.value !== bareCanonical)
      ) {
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

function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return arg.value.value;
  }
  return undefined;
}
