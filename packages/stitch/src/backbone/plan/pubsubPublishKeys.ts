import type {
  DocumentNode,
  FieldNode,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  getOperationAST,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import {
  getDirectiveExtensions,
  parseSelectionSet,
  type ExecutionRequest,
} from '@graphql-tools/utils';
import { getStitchingInfo } from '../../getStitchingInfo.js';

/** Prefixed response keys injected for gateway `@pubsubPublish` key hydration. */
export const PUBSUB_PUBLISH_KEY_ALIAS_PREFIX = '__pubsubPublishKey_';
/** Aliased `__typename` injected for abstract/concrete key materialization. */
export const PUBSUB_PUBLISH_TYPENAME_ALIAS = '__pubsubPublishTypename';

export type PubSubEntityResolutionMap = Map<string, Record<string, SelectionSetNode>>;

export type InjectPubSubPublishKeysResult = {
  document: DocumentNode;
  didInject: boolean;
  keyAliasPrefix: string;
  typenameAlias: string;
};

function mergeFieldSelectionNodes(existing: FieldNode, incoming: FieldNode): FieldNode {
  if (!existing.selectionSet && !incoming.selectionSet) {
    return incoming;
  }
  const sets = [existing.selectionSet, incoming.selectionSet].filter(
    (set): set is SelectionSetNode => set != null,
  );
  const mergedSet = mergeSelectionSets(sets);
  return {
    ...incoming,
    ...(mergedSet ? { selectionSet: mergedSet } : {}),
  };
}

function mergeSelectionSets(sets: SelectionSetNode[]): SelectionSetNode | undefined {
  if (!sets.length) {
    return undefined;
  }
  if (sets.length === 1) {
    return sets[0];
  }
  const fieldByResponseKey = new Map<string, FieldNode>();
  const otherSelections: SelectionNode[] = [];
  for (const set of sets) {
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        const responseKey = sel.alias?.value ?? sel.name.value;
        const prev = fieldByResponseKey.get(responseKey);
        fieldByResponseKey.set(responseKey, prev ? mergeFieldSelectionNodes(prev, sel) : sel);
      } else {
        otherSelections.push(sel);
      }
    }
  }
  return {
    kind: Kind.SELECTION_SET,
    selections: [...fieldByResponseKey.values(), ...otherSelections],
  };
}

/** Deep-merge plain objects; `incoming` wins on scalar / conflicting leaves. */
export function mergePreferIncoming(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) || Array.isArray(incoming)) {
    return incoming;
  }
  if (
    existing &&
    incoming &&
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    Object.getPrototypeOf(existing) === Object.prototype &&
    Object.getPrototypeOf(incoming) === Object.prototype
  ) {
    const left = existing as Record<string, unknown>;
    const right = incoming as Record<string, unknown>;
    const out: Record<string, unknown> = { ...left };
    for (const key of Object.keys(right)) {
      out[key] = key in left ? mergePreferIncoming(left[key], right[key]) : right[key];
    }
    return out;
  }
  return incoming;
}

function selectionSetFromKeyFields(fields: string): SelectionSetNode | undefined {
  const trimmed = fields.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return parseSelectionSet(`{ ${trimmed} }`, { noLocation: true });
  } catch {
    return undefined;
  }
}

/**
 * Build `typeName -> { entry -> key SelectionSet }` from stitch merge info,
 * falling back to live `@key(fields:)` when stitchingInfo is absent.
 * Multi-key types union every entry selection set for the publish stub.
 */
export function buildPubSubEntityResolutionMap(schema: GraphQLSchema): PubSubEntityResolutionMap {
  const map: PubSubEntityResolutionMap = new Map();
  const stitchingInfo = getStitchingInfo(schema);
  if (stitchingInfo?.mergedTypes) {
    for (const typeName in stitchingInfo.mergedTypes) {
      const merged = stitchingInfo.mergedTypes[typeName];
      if (!merged) {
        continue;
      }
      const byEntry: Record<string, SelectionSetNode> = Object.create(null);
      let index = 0;
      for (const [, selectionSet] of merged.selectionSets) {
        if (selectionSet?.selections?.length) {
          byEntry[`merge:${index++}`] = selectionSet;
        }
      }
      if (merged.entryPointSelectionSets) {
        for (const [, sets] of merged.entryPointSelectionSets) {
          for (const selectionSet of sets) {
            if (selectionSet?.selections?.length) {
              byEntry[`entry:${index++}`] = selectionSet;
            }
          }
        }
      }
      if (Object.keys(byEntry).length) {
        map.set(typeName, byEntry);
      }
    }
  }

  for (const typeName in schema.getTypeMap()) {
    if (map.has(typeName)) {
      continue;
    }
    const type = schema.getType(typeName);
    if (!type || (!isObjectType(type) && !isInterfaceType(type))) {
      continue;
    }
    const keys = getDirectiveExtensions<{ key: { fields: string } }>(type)?.key;
    if (!keys?.length) {
      continue;
    }
    const byEntry: Record<string, SelectionSetNode> = Object.create(null);
    let index = 0;
    for (const key of keys) {
      if (!key?.fields) {
        continue;
      }
      const selectionSet = selectionSetFromKeyFields(key.fields);
      if (selectionSet) {
        byEntry[`key:${index++}`] = selectionSet;
      }
    }
    if (Object.keys(byEntry).length) {
      map.set(typeName, byEntry);
    }
  }

  return map;
}

/** Union of every key selection set recorded for a type. */
export function unionEntityKeySelectionSet(
  entityInfo: Record<string, SelectionSetNode> | undefined,
): SelectionSetNode | undefined {
  if (!entityInfo) {
    return undefined;
  }
  return mergeSelectionSets(Object.values(entityInfo));
}

function topLevelFieldNames(selectionSet: SelectionSetNode): string[] {
  const names: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.push(sel.name.value);
    }
  }
  return names;
}

function selectionSetToPaths(selectionSet: SelectionSetNode, prefix: string[] = []): string[][] {
  const paths: string[][] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const next = [...prefix, sel.name.value];
      if (sel.selectionSet?.selections?.length) {
        paths.push(...selectionSetToPaths(sel.selectionSet, next));
      } else {
        paths.push(next);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      paths.push(...selectionSetToPaths(sel.selectionSet, prefix));
    }
  }
  return paths;
}

/**
 * Top-level source field names from a simple pubsub JSONSelection object
 * (`{ id title: name }` → `id`, `name`). Skips `$args` / `$context` style paths.
 */
export function sourceFieldsFromPubSubSelection(selection: string | undefined): string[] {
  if (selection == null || selection === '') {
    return [];
  }
  let body = selection.trim();
  if (body.startsWith('{') && body.endsWith('}')) {
    body = body.slice(1, -1);
  }
  const sources: string[] = [];
  for (const part of body.split(/\s+/).filter(Boolean)) {
    if (part.includes('$')) {
      continue;
    }
    const colon = part.indexOf(':');
    const source = (colon >= 0 ? part.slice(colon + 1) : part).trim();
    if (/^[_A-Za-z]\w*$/.test(source)) {
      sources.push(source);
    }
  }
  return sources;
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

function buildKeyPathFieldNodes(
  paths: string[][],
  typeName: string,
  keyAliasPrefix: string,
  existingAliases?: Set<string>,
): FieldNode[] {
  type KeyPathNode = { children: Map<string, KeyPathNode> };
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
      const alias = isTopLevel
        ? `${keyAliasPrefix}${typeName}__${fieldName}`
        : `${keyAliasPrefix}${fieldName}`;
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

function collectClientResponseKeys(document: DocumentNode): Set<string> {
  const keys = new Set<string>();
  visit(document, {
    Field(node) {
      keys.add(node.alias?.value ?? node.name.value);
    },
  });
  return keys;
}

function allocateNonConflictingPrefix(clientKeys: Set<string>, base: string): string {
  let prefix = base;
  let n = 0;
  const conflicts = () => {
    for (const key of clientKeys) {
      if (key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  };
  while (conflicts()) {
    n += 1;
    prefix = `${base}${n}_`;
  }
  return prefix;
}

export type PubSubPublishKeyHints = {
  /** Return types of `@pubsubPublish` fields that have discoverable keys. */
  keyedReturnTypes: Map<string, SelectionSetNode>;
  /** Extra top-level fields to inject per return type (from explicit selection). */
  extraFieldsByReturnType: Map<string, string[]>;
};

/**
 * Derive which return types need key (and optional selection-source) injection
 * from `@pubsubPublish` metadata on the schema.
 */
export function buildPubSubPublishKeyHints(
  schema: GraphQLSchema,
  entityResolutionMap: PubSubEntityResolutionMap,
): PubSubPublishKeyHints {
  const keyedReturnTypes = new Map<string, SelectionSetNode>();
  const extraFieldsByReturnType = new Map<string, string[]>();

  for (const typeName in schema.getTypeMap()) {
    const type = schema.getType(typeName);
    if (!type || !('getFields' in type)) {
      continue;
    }
    const fields = type.getFields();
    for (const fieldName in fields) {
      const fieldDef = fields[fieldName];
      if (!fieldDef) {
        continue;
      }
      const publishes = getDirectiveExtensions<{
        pubsubPublish: { pubsubTopic?: string; selection?: string };
      }>(fieldDef)?.pubsubPublish;
      if (!publishes?.length) {
        continue;
      }
      for (const pub of publishes) {
        if (!pub?.pubsubTopic) {
          continue;
        }
        const returnType = getNamedType(fieldDef.type);
        const concreteNames = isAbstractType(returnType)
          ? schema.getPossibleTypes(returnType).map(t => t.name)
          : [returnType.name];
        for (const concreteName of concreteNames) {
          const entityInfo = entityResolutionMap.get(concreteName);
          const keySet = unionEntityKeySelectionSet(entityInfo);
          if (keySet) {
            const prev = keyedReturnTypes.get(concreteName);
            keyedReturnTypes.set(
              concreteName,
              prev ? (mergeSelectionSets([prev, keySet]) ?? keySet) : keySet,
            );
          }
          const extras = sourceFieldsFromPubSubSelection(pub.selection);
          if (extras.length) {
            const prev = extraFieldsByReturnType.get(concreteName) ?? [];
            extraFieldsByReturnType.set(concreteName, [...new Set([...prev, ...extras])]);
          }
        }
      }
    }
  }

  return { keyedReturnTypes, extraFieldsByReturnType };
}

/**
 * Inject aliased entity key fields (and simple selection sources) under
 * `@pubsubPublish` return types so the gateway mutation result carries a
 * resolvable stub even when the client omitted those fields.
 */
export function injectPubSubPublishKeyFields(
  document: DocumentNode,
  schema: GraphQLSchema,
  hints: PubSubPublishKeyHints,
  operationName?: string | null,
): InjectPubSubPublishKeysResult {
  const noop: InjectPubSubPublishKeysResult = {
    document,
    didInject: false,
    keyAliasPrefix: PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
    typenameAlias: PUBSUB_PUBLISH_TYPENAME_ALIAS,
  };
  if (!hints.keyedReturnTypes.size && !hints.extraFieldsByReturnType.size) {
    return noop;
  }
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation || operation.operation !== 'mutation') {
    return noop;
  }

  const clientKeys = collectClientResponseKeys(document);
  const keyAliasPrefix = allocateNonConflictingPrefix(clientKeys, PUBSUB_PUBLISH_KEY_ALIAS_PREFIX);
  let typenameAlias = PUBSUB_PUBLISH_TYPENAME_ALIAS;
  let typenameAliasSuffix = 0;
  while (clientKeys.has(typenameAlias)) {
    typenameAliasSuffix += 1;
    typenameAlias = `${PUBSUB_PUBLISH_TYPENAME_ALIAS}_${typenameAliasSuffix}`;
  }

  const rootTypeNames = new Set<string>();
  const mutationType = schema.getMutationType();
  if (mutationType) rootTypeNames.add(mutationType.name);
  const queryType = schema.getQueryType();
  if (queryType) rootTypeNames.add(queryType.name);
  const subscriptionType = schema.getSubscriptionType();
  if (subscriptionType) rootTypeNames.add(subscriptionType.name);

  const typeInfo = new TypeInfo(schema);
  let changed = false;

  const pathsForType = (typeName: string): string[][] => {
    const paths: string[][] = [];
    const keySet = hints.keyedReturnTypes.get(typeName);
    if (keySet) {
      paths.push(...selectionSetToPaths(keySet));
    }
    for (const field of hints.extraFieldsByReturnType.get(typeName) ?? []) {
      if (!paths.some(p => p.length === 1 && p[0] === field)) {
        paths.push([field]);
      }
    }
    return paths;
  };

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
      SelectionSet: {
        leave(node) {
          const parentType = typeInfo.getParentType();
          if (!parentType || rootTypeNames.has(parentType.name)) {
            return undefined;
          }

          if (isObjectType(parentType)) {
            const neededPaths = pathsForType(parentType.name).filter(path => {
              if (path.length === 1 && hasUnconditionalUnaliasedField(node.selections, path[0]!)) {
                return false;
              }
              return true;
            });
            if (!neededPaths.length) {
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
              keyAliasPrefix,
              existingAliases,
            );
            if (!injectedFields.length) {
              return undefined;
            }
            changed = true;
            return {
              ...node,
              selections: [...node.selections, ...injectedFields],
            };
          }

          if (isAbstractType(parentType)) {
            const possibleTypes = schema.getPossibleTypes(parentType);
            const extraFragments: InlineFragmentNode[] = [];
            for (const concrete of possibleTypes) {
              const neededPaths = pathsForType(concrete.name);
              if (!neededPaths.length) {
                continue;
              }
              const fragSelections: SelectionNode[] = [
                {
                  kind: Kind.FIELD,
                  alias: { kind: Kind.NAME, value: typenameAlias },
                  name: { kind: Kind.NAME, value: '__typename' },
                },
                ...buildKeyPathFieldNodes(neededPaths, concrete.name, keyAliasPrefix),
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
            if (!extraFragments.length) {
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
      },
    }),
  );

  return {
    document: changed ? nextDoc : document,
    didInject: changed,
    keyAliasPrefix,
    typenameAlias,
  };
}

/**
 * Copy injected aliased key fields onto their GraphQL field names so publish
 * projection / JSONSelection can read them as normal leaves.
 */
export function materializeInjectedPubSubKeys(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => materializeInjectedPubSubKeys(entry, keyAliasPrefix, typenameAlias));
  }
  if (typeof value !== 'object' || value == null) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    out[key] = materializeInjectedPubSubKeys(record[key], keyAliasPrefix, typenameAlias);
  }
  if (typeof record[typenameAlias] === 'string' && out.__typename == null) {
    out.__typename = record[typenameAlias];
  }
  for (const key of Object.keys(record)) {
    if (!key.startsWith(keyAliasPrefix)) {
      continue;
    }
    const rest = key.slice(keyAliasPrefix.length);
    const sep = rest.indexOf('__');
    const fieldName = sep >= 0 ? rest.slice(sep + 2) : rest;
    if (!fieldName) {
      continue;
    }
    // Injected key leaves win over client aliases (e.g. `id: name`) and merge
    // into existing composite selections (e.g. organization { name } + key id).
    out[fieldName] =
      out[fieldName] === undefined ? out[key] : mergePreferIncoming(out[fieldName], out[key]);
  }
  return out;
}

/** Project a key stub from a (possibly injected) mutation field value. */
export function projectPubSubKeyStub(
  value: unknown,
  entityInfo: Record<string, SelectionSetNode> | undefined,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (value == null) {
    return value;
  }
  const materialized = materializeInjectedPubSubKeys(value, keyAliasPrefix, typenameAlias);
  const keySet = unionEntityKeySelectionSet(entityInfo);
  if (!keySet) {
    return materialized;
  }
  return projectSelectionSetLocal(materialized, keySet);
}

function projectSelectionSetLocal(data: unknown, selectionSet: SelectionSetNode): unknown {
  if (data == null) {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map(entry => projectSelectionSetLocal(entry, selectionSet));
  }
  if (typeof data !== 'object') {
    return data;
  }
  const record = data as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  if (typeof record.__typename === 'string') {
    projected.__typename = record.__typename;
  }
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const fieldName = selection.name.value;
      const responseKey = selection.alias?.value || selection.name.value;
      if (!Object.prototype.hasOwnProperty.call(record, responseKey)) {
        if (Object.prototype.hasOwnProperty.call(record, fieldName)) {
          const nextValue = selection.selectionSet
            ? projectSelectionSetLocal(record[fieldName], selection.selectionSet)
            : record[fieldName];
          projected[fieldName] =
            projected[fieldName] === undefined
              ? nextValue
              : mergePreferIncoming(projected[fieldName], nextValue);
        }
        continue;
      }
      const nextValue = selection.selectionSet
        ? projectSelectionSetLocal(record[responseKey], selection.selectionSet)
        : record[responseKey];
      projected[fieldName] =
        projected[fieldName] === undefined
          ? nextValue
          : mergePreferIncoming(projected[fieldName], nextValue);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (
        selection.typeCondition &&
        projected.__typename != null &&
        projected.__typename !== selection.typeCondition.name.value
      ) {
        continue;
      }
      const nested = projectSelectionSetLocal(record, selection.selectionSet);
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
          projected[k] = projected[k] === undefined ? v : mergePreferIncoming(projected[k], v);
        }
      }
    }
  }
  return projected;
}

export function preparePubSubPublishRequest(
  schema: GraphQLSchema,
  request: ExecutionRequest,
  entityResolutionMap: PubSubEntityResolutionMap,
): {
  request: ExecutionRequest;
  inject: InjectPubSubPublishKeysResult;
} {
  const hints = buildPubSubPublishKeyHints(schema, entityResolutionMap);
  const inject = injectPubSubPublishKeyFields(
    request.document,
    schema,
    hints,
    request.operationName,
  );
  if (!inject.didInject) {
    return { request, inject };
  }
  return {
    request: { ...request, document: inject.document },
    inject,
  };
}

export { topLevelFieldNames };
