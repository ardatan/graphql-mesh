import type {
  DirectiveNode,
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getArgumentValues,
  getNamedType,
  getOperationAST,
  getVariableValues,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  TypeInfo,
  valueFromASTUntyped,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import type { KeyValueCache } from '@graphql-mesh/types';
import { asGetArgumentValuesVariables, getDirectiveExtensions } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';

const CACHE_TAG_ENTRY_PREFIX = 'tag.';
const CACHE_TAG_KEY_ALIAS_PREFIX = '__cacheTagKey_';
const CACHE_TAG_TYPENAME_ALIAS = '__cacheTagTypeName';

const PLACEHOLDER_EXPR_REGEX =
  /^(\$args|\$key)\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

export interface CacheTagTemplatePart {
  kind: 'literal' | 'placeholder';
  value: string;
  root?: '$args' | '$key';
  path?: string[];
}

export interface ParsedCacheTagTemplate {
  format: string;
  parts: CacheTagTemplatePart[];
  hasKeyPlaceholders: boolean;
  hasArgsPlaceholders: boolean;
  keyPaths: string[][];
}

export interface SchemaCacheTagHints {
  hasAnyTags: boolean;
  hasAnyObjectTags: boolean;
  hasAnyKeyPlaceholders: boolean;
  queryFields: Map<string, ParsedCacheTagTemplate[]>;
  objectTypes: Map<string, ParsedCacheTagTemplate[]>;
  staticTagsByReturnField: Map<string, string[]>;
}

const schemaCacheTagCache = new WeakMap<GraphQLSchema, SchemaCacheTagHints>();

export function getCacheTagEntryId(tag: string): string {
  return `${CACHE_TAG_ENTRY_PREFIX}${encodeURIComponent(tag)}`;
}

/**
 * Invalidate every cached response associated with any of the given `@cacheTag` values.
 *
 * Cleans up the response entries together with their forward and reverse index keys
 * in the underlying `KeyValueCache`.
 */
export function invalidateResponseCacheByTags(
  meshCache: KeyValueCache,
  tags: Iterable<string>,
): MaybePromise<void> {
  const uniqueTags = new Set<string>();
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.length > 0) {
      uniqueTags.add(tag);
    }
  }
  if (uniqueTags.size === 0) {
    return undefined;
  }

  const responseIdsToDelete = new Set<string>();
  const tagLookupJobs: PromiseLike<unknown>[] = [];

  for (const tag of uniqueTags) {
    const prefix = `response-cache:${getCacheTagEntryId(tag)}:`;
    const job = handleMaybePromise(
      () => meshCache.getKeysByPrefix(prefix),
      keys => {
        const deleteJobs: PromiseLike<unknown>[] = [];
        for (const key of keys) {
          const responseId = key.slice(prefix.length);
          if (responseId) {
            responseIdsToDelete.add(responseId);
          }
          const delJob = meshCache.delete(key);
          if (isPromise(delJob)) {
            deleteJobs.push(delJob);
          }
        }
        if (deleteJobs.length === 0) {
          return undefined;
        }
        if (deleteJobs.length === 1) {
          return deleteJobs[0];
        }
        return Promise.all(deleteJobs);
      },
    );
    if (isPromise(job)) {
      tagLookupJobs.push(job);
    }
  }

  const waitTagLookups =
    tagLookupJobs.length === 0
      ? undefined
      : tagLookupJobs.length === 1
        ? tagLookupJobs[0]
        : Promise.all(tagLookupJobs);

  return handleMaybePromise(
    () => waitTagLookups,
    () => {
      if (responseIdsToDelete.size === 0) {
        return undefined;
      }
      const cleanupJobs: PromiseLike<unknown>[] = [];
      for (const responseId of responseIdsToDelete) {
        const delResponseJob = meshCache.delete(`response-cache:${responseId}`);
        if (isPromise(delResponseJob)) {
          cleanupJobs.push(delResponseJob);
        }
        const reversePrefix = `response-cache:${responseId}:`;
        const reverseJob = handleMaybePromise(
          () => meshCache.getKeysByPrefix(reversePrefix),
          reverseKeys => {
            const subJobs: PromiseLike<unknown>[] = [];
            for (const reverseKey of reverseKeys) {
              const entryId = reverseKey.slice(reversePrefix.length);
              const delRev = meshCache.delete(reverseKey);
              if (isPromise(delRev)) {
                subJobs.push(delRev);
              }
              if (entryId) {
                const delFwd = meshCache.delete(`response-cache:${entryId}:${responseId}`);
                if (isPromise(delFwd)) {
                  subJobs.push(delFwd);
                }
              }
            }
            if (subJobs.length === 0) {
              return undefined;
            }
            if (subJobs.length === 1) {
              return subJobs[0];
            }
            return Promise.all(subJobs);
          },
        );
        if (isPromise(reverseJob)) {
          cleanupJobs.push(reverseJob);
        }
      }
      if (cleanupJobs.length === 0) {
        return undefined;
      }
      if (cleanupJobs.length === 1) {
        return cleanupJobs[0].then(() => undefined);
      }
      return Promise.all(cleanupJobs).then(() => undefined);
    },
  );
}

export function parseCacheTagTemplate(format: string): ParsedCacheTagTemplate | undefined {
  if (!format) {
    return undefined;
  }
  const parts: CacheTagTemplatePart[] = [];
  const keyPaths: string[][] = [];
  let hasKeyPlaceholders = false;
  let hasArgsPlaceholders = false;
  let literalStart = 0;
  let i = 0;

  while (i < format.length) {
    const ch = format[i];
    if (ch === '{') {
      const end = format.indexOf('}', i + 1);
      if (end === -1) {
        return undefined;
      }
      const raw = format.slice(i + 1, end);
      if (raw.includes('{')) {
        return undefined;
      }
      const match = PLACEHOLDER_EXPR_REGEX.exec(raw);
      if (!match) {
        return undefined;
      }
      if (i > literalStart) {
        parts.push({ kind: 'literal', value: format.slice(literalStart, i) });
      }
      const root = match[1] as '$args' | '$key';
      const path = match[2].split('.');
      if (root === '$key') {
        hasKeyPlaceholders = true;
        keyPaths.push(path);
      } else {
        hasArgsPlaceholders = true;
      }
      parts.push({ kind: 'placeholder', value: raw, root, path });
      i = end + 1;
      literalStart = i;
      continue;
    }
    if (ch === '}') {
      return undefined;
    }
    i++;
  }

  if (literalStart < format.length) {
    parts.push({ kind: 'literal', value: format.slice(literalStart) });
  }

  return {
    format,
    parts,
    hasKeyPlaceholders,
    hasArgsPlaceholders,
    keyPaths,
  };
}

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

function getCoercedVariables(
  schema: GraphQLSchema,
  operation: ReturnType<typeof getOperationAST>,
  rawVariableValues: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!operation?.variableDefinitions?.length) {
    return rawVariableValues ?? {};
  }
  try {
    const coercedResult = getVariableValues(
      schema,
      operation.variableDefinitions,
      rawVariableValues ?? {},
    ) as {
      errors?: readonly unknown[];
      coerced?: Record<string, unknown>;
      variableValues?: { coerced: Record<string, unknown> };
    };
    if (!coercedResult.errors?.length) {
      if (coercedResult.variableValues?.coerced) {
        return coercedResult.variableValues.coerced;
      }
      if (coercedResult.coerced) {
        return coercedResult.coerced;
      }
    }
  } catch {
    // Fall back to raw variables + AST defaults below.
  }
  const merged: Record<string, unknown> = {};
  for (const varDef of operation.variableDefinitions) {
    const varName = varDef.variable.name.value;
    if (rawVariableValues && Object.prototype.hasOwnProperty.call(rawVariableValues, varName)) {
      merged[varName] = rawVariableValues[varName];
    } else if (varDef.defaultValue) {
      merged[varName] = valueFromASTUntyped(varDef.defaultValue);
    }
  }
  return merged;
}

function evalBooleanDirective(
  directive: DirectiveNode,
  coercedVariables: Record<string, unknown>,
): boolean | undefined {
  const ifArg = directive.arguments?.find(arg => arg.name.value === 'if');
  if (!ifArg) {
    return undefined;
  }
  if (ifArg.value.kind === Kind.BOOLEAN) {
    return ifArg.value.value;
  }
  if (ifArg.value.kind === Kind.VARIABLE) {
    const val = coercedVariables[ifArg.value.name.value];
    return typeof val === 'boolean' ? val : undefined;
  }
  return undefined;
}

function shouldIncludeSelection(
  node: { directives?: readonly DirectiveNode[] },
  coercedVariables: Record<string, unknown>,
): boolean {
  if (!node.directives?.length) {
    return true;
  }
  for (const directive of node.directives) {
    if (directive.name.value === 'skip') {
      if (evalBooleanDirective(directive, coercedVariables) === true) {
        return false;
      }
    } else if (directive.name.value === 'include') {
      if (evalBooleanDirective(directive, coercedVariables) === false) {
        return false;
      }
    }
  }
  return true;
}

function readPathValue(
  source: Record<string, unknown>,
  path: string[],
  checkAlias: boolean,
  rootTypeName?: string,
): unknown {
  let current: unknown = source;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    const obj = current as Record<string, unknown>;
    if (checkAlias) {
      if (i === 0 && rootTypeName) {
        const scopedAliasKey = `${CACHE_TAG_KEY_ALIAS_PREFIX}${rootTypeName}__${seg}`;
        if (Object.prototype.hasOwnProperty.call(obj, scopedAliasKey)) {
          current = obj[scopedAliasKey];
          continue;
        }
      }
      const aliasKey = `${CACHE_TAG_KEY_ALIAS_PREFIX}${seg}`;
      if (Object.prototype.hasOwnProperty.call(obj, aliasKey)) {
        current = obj[aliasKey];
        continue;
      }
    }
    current = obj[seg];
  }
  return current;
}

function renderTemplate(
  template: ParsedCacheTagTemplate,
  source: Record<string, unknown>,
  checkAlias: boolean,
  rootTypeName?: string,
): string {
  if (!template.hasArgsPlaceholders && !template.hasKeyPlaceholders) {
    return template.format;
  }
  let out = '';
  for (const part of template.parts) {
    if (part.kind === 'literal') {
      out += part.value;
    } else if (part.path) {
      const value = readPathValue(source, part.path, checkAlias, rootTypeName);
      out += value == null ? '' : String(value);
    }
  }
  return out;
}

export function collectQueryFieldCacheTags(params: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  variableValues?: Record<string, unknown> | null;
  hints: SchemaCacheTagHints;
}): Set<string> {
  const tags = new Set<string>();
  const { schema, document, operationName, variableValues, hints } = params;
  if (hints.queryFields.size === 0) {
    return tags;
  }
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation || operation.operation !== 'query') {
    return tags;
  }
  const queryType = schema.getQueryType();
  if (!queryType) {
    return tags;
  }

  const coercedVariables = getCoercedVariables(schema, operation, variableValues);
  const argVars = asGetArgumentValuesVariables(coercedVariables);
  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }
  const visitedFragments = new Set<string>();
  const queryFields = queryType.getFields();

  const walkRootSelectionSet = (selectionSet: SelectionSetNode) => {
    for (const selection of selectionSet.selections) {
      if (!shouldIncludeSelection(selection, coercedVariables)) {
        continue;
      }
      if (selection.kind === Kind.FIELD) {
        const fieldName = selection.name.value;
        const templates = hints.queryFields.get(fieldName);
        if (!templates?.length) {
          continue;
        }
        const fieldDef = queryFields[fieldName];
        let args: Record<string, unknown> = {};
        if (fieldDef && templates.some(t => t.hasArgsPlaceholders)) {
          try {
            args = getArgumentValues(fieldDef, selection, argVars);
          } catch {
            args = {};
          }
        }
        for (const template of templates) {
          tags.add(renderTemplate(template, args, false));
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (!selection.typeCondition || selection.typeCondition.name.value === queryType.name) {
          walkRootSelectionSet(selection.selectionSet);
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragName = selection.name.value;
        if (visitedFragments.has(fragName)) {
          continue;
        }
        const fragment = fragmentsByName.get(fragName);
        if (fragment && fragment.typeCondition.name.value === queryType.name) {
          visitedFragments.add(fragName);
          walkRootSelectionSet(fragment.selectionSet);
        }
      }
    }
  };

  walkRootSelectionSet(operation.selectionSet);
  return tags;
}

interface KeyPathNode {
  children: Map<string, KeyPathNode>;
}

function buildKeyPathFieldNodes(
  paths: string[][],
  typeName: string,
  existingAliases?: Set<string>,
): FieldNode[] {
  const root: KeyPathNode = { children: new Map() };
  for (const path of paths) {
    let cur = root;
    for (const seg of path) {
      let next = cur.children.get(seg);
      if (!next) {
        next = { children: new Map() };
        cur.children.set(seg, next);
      }
      cur = next;
    }
  }

  const toFieldNodes = (node: KeyPathNode, isTopLevel: boolean): FieldNode[] => {
    const fields: FieldNode[] = [];
    for (const [fieldName, child] of node.children) {
      // Scope top-level injected aliases by concrete type name so union/interface
      // members with same-named key fields of different types never fail FieldsInSetCanMerge.
      const alias = isTopLevel
        ? `${CACHE_TAG_KEY_ALIAS_PREFIX}${typeName}__${fieldName}`
        : `${CACHE_TAG_KEY_ALIAS_PREFIX}${fieldName}`;
      if (isTopLevel && existingAliases?.has(alias)) {
        continue;
      }
      fields.push({
        kind: Kind.FIELD,
        alias: { kind: Kind.NAME, value: alias },
        name: { kind: Kind.NAME, value: fieldName },
        ...(child.children.size > 0
          ? {
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: toFieldNodes(child, false),
              },
            }
          : {}),
      });
    }
    return fields;
  };

  return toFieldNodes(root, true);
}

function collectReachableFragmentsAndIncremental(
  document: DocumentNode,
  operation: ReturnType<typeof getOperationAST>,
): { reachableFragments: Set<string>; hasIncremental: boolean } {
  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }
  const reachableFragments = new Set<string>();
  let hasIncremental = false;

  const inspect = (node: SelectionSetNode) => {
    visit(node, {
      Directive(dir) {
        if (dir.name.value === 'defer' || dir.name.value === 'stream') {
          hasIncremental = true;
        }
      },
      FragmentSpread(spread) {
        const fragName = spread.name.value;
        if (reachableFragments.has(fragName)) {
          return;
        }
        const frag = fragmentsByName.get(fragName);
        if (frag) {
          reachableFragments.add(fragName);
          inspect(frag.selectionSet);
        }
      },
    });
  };

  if (operation) {
    inspect(operation.selectionSet);
  }
  return { reachableFragments, hasIncremental };
}

function hasUnconditionalUnaliasedField(
  selections: readonly SelectionNode[],
  fieldName: string,
): boolean {
  return selections.some(
    sel =>
      sel.kind === Kind.FIELD &&
      !sel.alias &&
      sel.name.value === fieldName &&
      !sel.directives?.length,
  );
}

export function injectCacheTagKeyFields(
  document: DocumentNode,
  schema: GraphQLSchema,
  hints: SchemaCacheTagHints,
  operationName?: string | null,
): DocumentNode {
  if (!hints.hasAnyObjectTags) {
    return document;
  }
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation || operation.operation === 'subscription') {
    return document;
  }

  const { reachableFragments, hasIncremental } = collectReachableFragmentsAndIncremental(
    document,
    operation,
  );
  if (hasIncremental) {
    return document;
  }

  const rootTypeNames = new Set<string>();
  const queryType = schema.getQueryType();
  const mutationType = schema.getMutationType();
  const subscriptionType = schema.getSubscriptionType();
  if (queryType) rootTypeNames.add(queryType.name);
  if (mutationType) rootTypeNames.add(mutationType.name);
  if (subscriptionType) rootTypeNames.add(subscriptionType.name);

  const typeInfo = new TypeInfo(schema);
  let changed = false;

  const nextDoc = visit(
    document,
    visitWithTypeInfo(typeInfo, {
      OperationDefinition: {
        enter(node) {
          if (node !== operation) {
            return false;
          }
          return undefined;
        },
      },
      FragmentDefinition: {
        enter(node) {
          if (!reachableFragments.has(node.name.value)) {
            return false;
          }
          return undefined;
        },
      },
      SelectionSet(node) {
        const parentType = typeInfo.getParentType();
        if (!parentType || rootTypeNames.has(parentType.name)) {
          return undefined;
        }

        if (isObjectType(parentType)) {
          const templates = hints.objectTypes.get(parentType.name);
          if (!templates?.length) {
            return undefined;
          }
          const neededPaths: string[][] = [];
          for (const template of templates) {
            for (const path of template.keyPaths) {
              if (path.length === 1 && hasUnconditionalUnaliasedField(node.selections, path[0])) {
                continue;
              }
              neededPaths.push(path);
            }
          }
          if (neededPaths.length === 0) {
            return undefined;
          }
          const existingAliases = new Set<string>();
          for (const sel of node.selections) {
            if (sel.kind === Kind.FIELD && sel.alias) {
              existingAliases.add(sel.alias.value);
            }
          }
          const injectedFields = buildKeyPathFieldNodes(
            neededPaths,
            parentType.name,
            existingAliases,
          );
          if (injectedFields.length === 0) {
            return undefined;
          }
          changed = true;
          return {
            ...node,
            selections: [...node.selections, ...injectedFields],
          };
        }

        if (isInterfaceType(parentType) || isUnionType(parentType)) {
          const possibleTypes = schema.getPossibleTypes(parentType);
          const extraFragments: InlineFragmentNode[] = [];
          for (const concrete of possibleTypes) {
            const templates = hints.objectTypes.get(concrete.name);
            if (!templates?.length) {
              continue;
            }
            const keyPaths: string[][] = [];
            for (const template of templates) {
              for (const path of template.keyPaths) {
                keyPaths.push(path);
              }
            }
            const fragSelections: SelectionNode[] = [
              {
                kind: Kind.FIELD,
                alias: { kind: Kind.NAME, value: CACHE_TAG_TYPENAME_ALIAS },
                name: { kind: Kind.NAME, value: '__typename' },
              },
              ...buildKeyPathFieldNodes(keyPaths, concrete.name),
            ];
            extraFragments.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: concrete.name },
              },
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: fragSelections,
              },
            });
          }
          if (extraFragments.length === 0) {
            return undefined;
          }
          changed = true;
          return {
            ...node,
            selections: [...node.selections, ...extraFragments],
          };
        }

        return undefined;
      },
    }),
  );

  return changed ? nextDoc : document;
}

export function extractEntityCacheTagsAndStripResult(
  data: unknown,
  hints: SchemaCacheTagHints,
): { data: unknown; tags: Set<string> } {
  const tags = new Set<string>();

  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(walk);
    }
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto != null && proto !== Object.prototype) {
      return value;
    }

    const record = value as Record<string, unknown>;
    const typename =
      (typeof record[CACHE_TAG_TYPENAME_ALIAS] === 'string'
        ? (record[CACHE_TAG_TYPENAME_ALIAS] as string)
        : undefined) ??
      (typeof record.__responseCacheTypeName === 'string'
        ? (record.__responseCacheTypeName as string)
        : undefined) ??
      (typeof record.__typename === 'string' ? (record.__typename as string) : undefined);

    if (typename) {
      const templates = hints.objectTypes.get(typename);
      if (templates?.length) {
        for (const template of templates) {
          tags.add(renderTemplate(template, record, true, typename));
        }
      }
    }

    const cleaned: Record<string, unknown> = {};
    for (const key in record) {
      if (key === CACHE_TAG_TYPENAME_ALIAS || key.startsWith(CACHE_TAG_KEY_ALIAS_PREFIX)) {
        continue;
      }
      const fieldValue = record[key];
      if (
        typename &&
        key !== '__responseCacheTypeName' &&
        key !== '__responseCacheId' &&
        (fieldValue == null || (Array.isArray(fieldValue) && fieldValue.length === 0))
      ) {
        const staticTags = hints.staticTagsByReturnField.get(`${typename}.${key}`);
        if (staticTags) {
          for (const staticTag of staticTags) {
            tags.add(staticTag);
          }
        }
      }
      cleaned[key] = walk(fieldValue);
    }
    return cleaned;
  };

  return { data: walk(data), tags };
}
