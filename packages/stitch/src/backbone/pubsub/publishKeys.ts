import type {
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  getNullableType,
  getOperationAST,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  isRequiredArgument,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { getDirectiveExtensions, parseSelectionSet } from '@graphql-tools/utils';
import { getStitchingInfo } from '../../getStitchingInfo.js';

/** Prefixed response keys injected for gateway `@pubsubPublish` key hydration. */
export const PUBSUB_PUBLISH_KEY_ALIAS_PREFIX = '__pubsubPublishKey_';
/** Aliased `__typename` injected for abstract/concrete key materialization. */
export const PUBSUB_PUBLISH_TYPENAME_ALIAS = '__pubsubPublishTypename';

/**
 * Encode a top-level injected key alias.
 * Uses `len_typeName_field` (valid GraphQL Name chars) so type names that end
 * with `_` cannot shift the field name the way `Type__field` could.
 */
export function encodePubSubPublishKeyAlias(
  keyAliasPrefix: string,
  typeName: string,
  fieldName: string,
): string {
  return `${keyAliasPrefix}${typeName.length}_${typeName}_${fieldName}`;
}

/** Decode a top-level injected key alias into its GraphQL field name, or null. */
export function decodePubSubPublishKeyAlias(key: string, keyAliasPrefix: string): string | null {
  if (!key.startsWith(keyAliasPrefix)) {
    return null;
  }
  const rest = key.slice(keyAliasPrefix.length);
  const firstSep = rest.indexOf('_');
  if (firstSep <= 0) {
    // Nested aliases: `__pubsubPublishKey_<field>` (no type segment).
    return /^[_A-Za-z]\w*$/.test(rest) ? rest : null;
  }
  const lenStr = rest.slice(0, firstSep);
  if (!/^\d+$/.test(lenStr)) {
    // Nested aliases whose field name contains `_`.
    return /^[_A-Za-z]\w*$/.test(rest) ? rest : null;
  }
  const len = Number(lenStr);
  if (!Number.isInteger(len) || len <= 0) {
    return null;
  }
  const afterLen = rest.slice(firstSep + 1);
  if (afterLen.length < len + 1 || afterLen[len] !== '_') {
    return null;
  }
  return afterLen.slice(len + 1) || null;
}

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
 * Peel one balanced outer `{ … }` wrapper when it spans the whole selection.
 */
function peelOuterPubSubSelectionObject(selection: string): string {
  const body = selection.trim();
  if (!body.startsWith('{') || !body.endsWith('}')) {
    return body;
  }
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && i !== body.length - 1) {
        return body;
      }
    }
  }
  return depth === 0 ? body.slice(1, -1).trim() : body;
}

function skipBalancedBraces(body: string, start: number): number {
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '{') {
      depth++;
    } else if (body[i] === '}') {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return body.length;
}

/**
 * Top-level source field names from a pubsub JSONSelection object
 * (`{ id title: name }` -> `id`, `name`). Uses alias/source grammar so
 * `title: name` contributes `name`, not `title`. Skips `$args` / `$context`
 * paths and composite `{ … }` entries (entity keys cover those).
 */
export function sourceFieldsFromPubSubSelection(selection: string | undefined): string[] {
  if (selection == null || selection === '') {
    return [];
  }
  const body = peelOuterPubSubSelectionObject(selection);
  const sources: string[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i]!)) {
      i++;
    }
    if (i >= body.length) {
      break;
    }
    if (body[i] === '{') {
      i = skipBalancedBraces(body, i);
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    let source = nameMatch[1]!;
    i += source.length;
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    if (body[i] === ':') {
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      if (body[i] === '$') {
        // `$args` / `$context` / `$this` — not a schema source field.
        while (i < body.length && !/[\s,{]/.test(body[i]!)) {
          i++;
        }
        if (body[i] === '{') {
          i = skipBalancedBraces(body, i);
        }
        continue;
      }
      const srcMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (!srcMatch) {
        continue;
      }
      source = srcMatch[1]!;
      i += source.length;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
    }
    if (body[i] === '{') {
      // Composite mapping — leaf extras are not injected for these.
      i = skipBalancedBraces(body, i);
      continue;
    }
    if (/^[_A-Za-z]\w*$/.test(source)) {
      sources.push(source);
    }
  }
  return [...new Set(sources)];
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
        ? encodePubSubPublishKeyAlias(keyAliasPrefix, typeName, fieldName)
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
  /**
   * Explicit selection sources scoped by publish site
   * (`ParentType.fieldName` -> returnTypeName -> field names). Entity keys stay
   * type-indexed; extras must not leak across sibling publish fields.
   */
  extraFieldsByPublishField: Map<string, Map<string, string[]>>;
};

function publishFieldHintKey(parentTypeName: string, fieldName: string): string {
  return `${parentTypeName}.${fieldName}`;
}

/** Keep only key fields that exist on the concrete member type. */
function filterKeySetToObjectType(
  keySet: SelectionSetNode,
  objectType: GraphQLObjectType,
): SelectionSetNode | undefined {
  const fields = objectType.getFields();
  const selections = keySet.selections.filter(
    sel => sel.kind === Kind.FIELD && fields[sel.name.value] != null,
  );
  if (!selections.length) {
    return undefined;
  }
  return { kind: Kind.SELECTION_SET, selections };
}

/**
 * Derive which return types need key (and optional selection-source) injection
 * from `@pubsubPublish` metadata on the schema.
 */
export function buildPubSubPublishKeyHints(
  schema: GraphQLSchema,
  entityResolutionMap: PubSubEntityResolutionMap,
): PubSubPublishKeyHints {
  const keyedReturnTypes = new Map<string, SelectionSetNode>();
  const extraFieldsByPublishField = new Map<string, Map<string, string[]>>();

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
        const siteKey = publishFieldHintKey(typeName, fieldName);
        for (const concreteName of concreteNames) {
          const concreteType = schema.getType(concreteName);
          let keySet = unionEntityKeySelectionSet(entityResolutionMap.get(concreteName));
          // Prefer concrete keys; when absent, fall back to the abstract return
          // type's declared key (runtime stub uses the same fallback).
          if (!keySet && isAbstractType(returnType) && concreteType && isObjectType(concreteType)) {
            const abstractKeySet = unionEntityKeySelectionSet(
              entityResolutionMap.get(returnType.name),
            );
            if (abstractKeySet) {
              keySet = filterKeySetToObjectType(abstractKeySet, concreteType);
            }
          }
          if (keySet) {
            const prev = keyedReturnTypes.get(concreteName);
            keyedReturnTypes.set(
              concreteName,
              prev ? (mergeSelectionSets([prev, keySet]) ?? keySet) : keySet,
            );
          }
          const extras = sourceFieldsFromPubSubSelection(pub.selection);
          if (extras.length) {
            const concreteFields =
              concreteType && 'getFields' in concreteType ? concreteType.getFields() : null;
            // Only inject argument-free leaf sources. Composites need a
            // subselection (entity keys cover those); required-arg leaves would
            // fail the mutation fetch if synthesized bare.
            const validExtras = concreteFields
              ? extras.filter(name => {
                  const field = concreteFields[name];
                  if (!field || !('args' in field)) {
                    return false;
                  }
                  if (field.args.some(arg => isRequiredArgument(arg))) {
                    return false;
                  }
                  return isLeafType(getNamedType(field.type));
                })
              : [];
            if (validExtras.length) {
              let byReturn = extraFieldsByPublishField.get(siteKey);
              if (!byReturn) {
                byReturn = new Map();
                extraFieldsByPublishField.set(siteKey, byReturn);
              }
              const prev = byReturn.get(concreteName) ?? [];
              byReturn.set(concreteName, [...new Set([...prev, ...validExtras])]);
            }
          }
        }
      }
    }
  }

  return { keyedReturnTypes, extraFieldsByPublishField };
}

function fieldDefinesPubSubPublish(fieldDef: unknown): boolean {
  if (!fieldDef || typeof fieldDef !== 'object') {
    return false;
  }
  const publishes = getDirectiveExtensions<{
    pubsubPublish: { pubsubTopic?: string };
  }>(fieldDef as Parameters<typeof getDirectiveExtensions>[0])?.pubsubPublish;
  return !!publishes?.some(p => p?.pubsubTopic);
}

/**
 * True when a named fragment (transitively) selects a `@pubsubPublish` field.
 * Used so abstract ancestors that only reach publish via FragmentSpread still
 * get a typename alias for cleanup.
 */
function fragmentTreeHasPubSubPublish(
  fragName: string,
  schema: GraphQLSchema,
  fragments: Map<string, FragmentDefinitionNode>,
  cache: Map<string, boolean>,
  stack: Set<string>,
): boolean {
  const cached = cache.get(fragName);
  if (cached != null) {
    return cached;
  }
  if (stack.has(fragName)) {
    return false;
  }
  const frag = fragments.get(fragName);
  if (!frag?.selectionSet) {
    cache.set(fragName, false);
    return false;
  }
  stack.add(fragName);
  const parentType = schema.getType(frag.typeCondition.name.value);
  const result = selectionsHaveNestedPubSubPublish(
    frag.selectionSet.selections,
    parentType,
    schema,
    fragments,
    cache,
    stack,
  );
  stack.delete(fragName);
  cache.set(fragName, result);
  return result;
}

function selectionsHaveNestedPubSubPublish(
  selections: readonly SelectionNode[],
  parentType: ReturnType<GraphQLSchema['getType']>,
  schema: GraphQLSchema,
  fragments: Map<string, FragmentDefinitionNode>,
  cache: Map<string, boolean>,
  stack: Set<string>,
): boolean {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.name.value.startsWith('__')) {
        continue;
      }
      if (!parentType || (!isObjectType(parentType) && !isInterfaceType(parentType))) {
        continue;
      }
      const fieldDef = parentType.getFields()[selection.name.value];
      if (fieldDefinesPubSubPublish(fieldDef)) {
        return true;
      }
      if (selection.selectionSet && fieldDef) {
        if (
          selectionsHaveNestedPubSubPublish(
            selection.selectionSet.selections,
            getNamedType(fieldDef.type),
            schema,
            fragments,
            cache,
            stack,
          )
        ) {
          return true;
        }
      }
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (!selection.selectionSet) {
        continue;
      }
      const narrowed = selection.typeCondition
        ? schema.getType(selection.typeCondition.name.value)
        : parentType;
      if (
        selectionsHaveNestedPubSubPublish(
          selection.selectionSet.selections,
          narrowed,
          schema,
          fragments,
          cache,
          stack,
        )
      ) {
        return true;
      }
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      if (fragmentTreeHasPubSubPublish(selection.name.value, schema, fragments, cache, stack)) {
        return true;
      }
    }
  }
  return false;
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
  if (!hints.keyedReturnTypes.size && !hints.extraFieldsByPublishField.size) {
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

  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(def.name.value, def);
    }
  }
  const fragmentPubSubCache = new Map<string, boolean>();

  const rootTypeNames = new Set<string>();
  const mutationType = schema.getMutationType();
  if (mutationType) rootTypeNames.add(mutationType.name);
  const queryType = schema.getQueryType();
  if (queryType) rootTypeNames.add(queryType.name);
  const subscriptionType = schema.getSubscriptionType();
  if (subscriptionType) rootTypeNames.add(subscriptionType.name);

  const typeInfo = new TypeInfo(schema);
  let changed = false;
  // Only inject keys for the concrete return types of the current
  // `@pubsubPublish` field (not nested entity selections under that return).
  type PublishFrame = {
    returns: Set<string>;
    /** `ParentType.fieldName` for scoping explicit selection sources. */
    siteKey: string;
  };
  const publishReturnStack: Array<PublishFrame | null> = [];
  // Depth of abstract selection sets enclosing the current position. When a
  // `@pubsubPublish` field is entered, every enclosing abstract depth is marked
  // so leave injects a collision-safe typename for cleanup.
  let abstractSelectionDepth = 0;
  const abstractDepthsNeedingTypename = new Set<number>();

  const markEnclosingAbstractsForTypename = () => {
    for (let depth = 1; depth <= abstractSelectionDepth; depth++) {
      abstractDepthsNeedingTypename.add(depth);
    }
  };

  const currentPublishFrame = (): PublishFrame | null => {
    if (!publishReturnStack.length) {
      return null;
    }
    return publishReturnStack[publishReturnStack.length - 1] ?? null;
  };

  const pathsForType = (typeName: string): string[][] => {
    const paths: string[][] = [];
    const keySet = hints.keyedReturnTypes.get(typeName);
    if (keySet) {
      paths.push(...selectionSetToPaths(keySet));
    }
    const frame = currentPublishFrame();
    const extras = frame
      ? hints.extraFieldsByPublishField.get(frame.siteKey)?.get(typeName)
      : undefined;
    for (const field of extras ?? []) {
      if (!paths.some(p => p.length === 1 && p[0] === field)) {
        paths.push([field]);
      }
    }
    return paths;
  };

  // Only the current field frame. Skipping null frames reused an outer publish
  // return across child fields (e.g. `related { name }` under `createProduct`).
  // Fragments at the same response level do not push frames, so the publish
  // entry stays visible across spreads/inlines.
  const currentPublishReturns = (): Set<string> | null => {
    return currentPublishFrame()?.returns ?? null;
  };

  const typenameFieldNode = (): FieldNode => ({
    kind: Kind.FIELD,
    alias: { kind: Kind.NAME, value: typenameAlias },
    name: { kind: Kind.NAME, value: '__typename' },
  });

  const hasTypenameAlias = (selections: readonly SelectionNode[]): boolean =>
    selections.some(
      sel =>
        sel.kind === Kind.FIELD &&
        (sel.alias?.value === typenameAlias ||
          (!sel.alias && sel.name.value === '__typename' && typenameAlias === '__typename')),
    );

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
        enter() {
          const parentType = typeInfo.getParentType();
          if (parentType && isAbstractType(parentType) && !rootTypeNames.has(parentType.name)) {
            abstractSelectionDepth += 1;
          }
          return undefined;
        },
        leave(node) {
          const allowedReturns = currentPublishReturns();
          const parentType = typeInfo.getParentType();
          const leavingAbstract =
            !!parentType && isAbstractType(parentType) && !rootTypeNames.has(parentType.name);
          const needsAncestorTypename =
            leavingAbstract && abstractDepthsNeedingTypename.has(abstractSelectionDepth);

          if (!parentType || rootTypeNames.has(parentType.name)) {
            if (leavingAbstract) {
              abstractDepthsNeedingTypename.delete(abstractSelectionDepth);
              abstractSelectionDepth -= 1;
            }
            return undefined;
          }

          let nextSelections = node.selections;
          let replaced = false;

          if (isObjectType(parentType)) {
            if (allowedReturns && allowedReturns.has(parentType.name)) {
              const neededPaths = pathsForType(parentType.name).filter(path => {
                if (
                  path.length === 1 &&
                  hasUnconditionalUnaliasedField(node.selections, path[0]!)
                ) {
                  return false;
                }
                return true;
              });
              if (neededPaths.length) {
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
                if (injectedFields.length) {
                  nextSelections = [...nextSelections, ...injectedFields];
                  replaced = true;
                }
              }
            }
          } else if (isAbstractType(parentType)) {
            const extraFragments: InlineFragmentNode[] = [];
            if (allowedReturns) {
              const possibleTypes = schema.getPossibleTypes(parentType);
              for (const concrete of possibleTypes) {
                if (!allowedReturns.has(concrete.name)) {
                  continue;
                }
                const neededPaths = pathsForType(concrete.name);
                if (!neededPaths.length) {
                  continue;
                }
                const fragSelections: SelectionNode[] = [
                  typenameFieldNode(),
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
            }

            if (extraFragments.length) {
              nextSelections = [...nextSelections, ...extraFragments];
              replaced = true;
            }

            if (
              (needsAncestorTypename || extraFragments.length > 0) &&
              !hasTypenameAlias(nextSelections)
            ) {
              nextSelections = [...nextSelections, typenameFieldNode()];
              replaced = true;
            }
          }

          if (leavingAbstract) {
            abstractDepthsNeedingTypename.delete(abstractSelectionDepth);
            abstractSelectionDepth -= 1;
          }

          if (!replaced) {
            return undefined;
          }
          changed = true;
          return {
            ...node,
            selections: nextSelections,
          };
        },
      },
      Field: {
        enter(node) {
          const fieldDef = typeInfo.getFieldDef();
          let frame: PublishFrame | null = null;
          if (fieldDef) {
            const publishes = getDirectiveExtensions<{
              pubsubPublish: { pubsubTopic?: string };
            }>(fieldDef)?.pubsubPublish;
            if (publishes?.some(p => p?.pubsubTopic)) {
              const returnType = getNamedType(fieldDef.type);
              const parentType = typeInfo.getParentType();
              frame = {
                returns: new Set(
                  isAbstractType(returnType)
                    ? schema.getPossibleTypes(returnType).map(t => t.name)
                    : [returnType.name],
                ),
                siteKey: publishFieldHintKey(parentType?.name ?? '', node.name.value),
              };
              markEnclosingAbstractsForTypename();
            }
          }
          publishReturnStack.push(frame);
          return undefined;
        },
        leave() {
          publishReturnStack.pop();
          return undefined;
        },
      },
      // Named fragments are visited as top-level defs, so a publish field inside
      // one does not run under the operation's abstract SelectionSet depth. Mark
      // enclosing abstracts when a spread targets a fragment that publishes.
      FragmentSpread: {
        enter(node) {
          if (abstractSelectionDepth <= 0) {
            return undefined;
          }
          if (
            fragmentTreeHasPubSubPublish(
              node.name.value,
              schema,
              fragments,
              fragmentPubSubCache,
              new Set(),
            )
          ) {
            markEnclosingAbstractsForTypename();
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

export type MaterializeInjectedPubSubKeysOptions = {
  /** When set with `outputType`, leaf/custom scalar values stay opaque. */
  schema?: GraphQLSchema;
  outputType?: GraphQLOutputType;
  /**
   * Client selection under this value. Response keys are resolved to schema
   * field names so aliases like `details: meta` keep JSON scalars opaque.
   */
  selections?: readonly SelectionNode[];
  fragments?: Record<string, FragmentDefinitionNode>;
};

type MaterializeCtx = {
  keyAliasPrefix: string;
  typenameAlias: string;
  fragments: Record<string, FragmentDefinitionNode>;
};

function fragmentAppliesToRuntime(
  schema: GraphQLSchema | undefined,
  typeCondName: string | undefined,
  runtimeTypename: string | undefined,
): boolean {
  if (!typeCondName) {
    return true;
  }
  if (!runtimeTypename || !schema) {
    return true;
  }
  if (runtimeTypename === typeCondName) {
    return true;
  }
  const cond = schema.getType(typeCondName);
  const concrete = schema.getType(runtimeTypename);
  if (!cond || !concrete || !isObjectType(concrete)) {
    return false;
  }
  return isAbstractType(cond) && schema.isSubType(cond, concrete);
}

/**
 * Map response keys to schema field names from the active selection set
 * (including inline / named fragments at this level). When `runtimeTypename`
 * is known, skip fragments that do not apply so a later sibling cannot
 * overwrite the mapping for the concrete type.
 */
function responseKeyToFieldNameMap(
  selections: readonly SelectionNode[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  schema?: GraphQLSchema,
  runtimeTypename?: string,
  visitedFragments: Set<string> = new Set(),
): Map<string, string> | undefined {
  if (!selections?.length) {
    return undefined;
  }
  const map = new Map<string, string>();
  const visit = (sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        map.set(sel.alias?.value ?? sel.name.value, sel.name.value);
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const typeCond = sel.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visit(sel.selectionSet.selections);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const name = sel.name.value;
        if (visitedFragments.has(name)) {
          continue;
        }
        const frag = fragments[name];
        if (!frag?.selectionSet) {
          continue;
        }
        const typeCond = frag.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visitedFragments.add(name);
        visit(frag.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return map;
}

function childSelectionsForResponseKey(
  selections: readonly SelectionNode[] | undefined,
  responseKey: string,
  fragments: Record<string, FragmentDefinitionNode>,
  schema?: GraphQLSchema,
  runtimeTypename?: string,
  visitedFragments: Set<string> = new Set(),
): SelectionNode[] | undefined {
  if (!selections?.length) {
    return undefined;
  }
  const child: SelectionNode[] = [];
  const visit = (sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        const key = sel.alias?.value ?? sel.name.value;
        if (key === responseKey && sel.selectionSet) {
          child.push(...sel.selectionSet.selections);
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const typeCond = sel.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visit(sel.selectionSet.selections);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const name = sel.name.value;
        if (visitedFragments.has(name)) {
          continue;
        }
        const frag = fragments[name];
        if (!frag?.selectionSet) {
          continue;
        }
        const typeCond = frag.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visitedFragments.add(name);
        visit(frag.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return child.length ? child : undefined;
}

/**
 * Copy injected aliased key fields onto their GraphQL field names so publish
 * projection / JSONSelection can read them as normal leaves.
 *
 * With `schema` + `outputType`, custom scalar / enum / leaf values are opaque:
 * nested lookalike keys are not decoded. Without them, only plain objects that
 * already carry inject aliases are walked (legacy callers / unit fixtures).
 */
export function materializeInjectedPubSubKeys(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
  options?: MaterializeInjectedPubSubKeysOptions,
): unknown {
  if (options?.schema && options.outputType) {
    return materializeAlongOutputType(
      value,
      options.schema,
      options.outputType,
      {
        keyAliasPrefix,
        typenameAlias,
        fragments: options.fragments ?? Object.create(null),
      },
      options.selections,
    );
  }
  return materializePlainObjectsWithInjects(value, keyAliasPrefix, typenameAlias);
}

function materializeAlongOutputType(
  value: unknown,
  schema: GraphQLSchema,
  outputType: GraphQLOutputType,
  ctx: MaterializeCtx,
  selections?: readonly SelectionNode[],
): unknown {
  if (value == null) {
    return value;
  }
  const nullable = getNullableType(outputType);
  if (isListType(nullable)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(entry =>
      materializeAlongOutputType(entry, schema, nullable.ofType, ctx, selections),
    );
  }
  if (isLeafType(nullable)) {
    // Custom scalars / enums stay opaque (no deep alias decode).
    return value;
  }
  if (isAbstractType(nullable)) {
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    const record = value as Record<string, unknown>;
    const fromAlias = record[ctx.typenameAlias];
    const fromTypename = record.__typename;
    const typename =
      typeof fromAlias === 'string'
        ? fromAlias
        : typeof fromTypename === 'string'
          ? fromTypename
          : undefined;
    const concrete = typename ? schema.getType(typename) : null;
    if (!concrete || !isObjectType(concrete)) {
      return materializeObjectRecord(record, null, schema, ctx, selections);
    }
    return materializeObjectRecord(record, concrete, schema, ctx, selections);
  }
  if (isObjectType(nullable)) {
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    return materializeObjectRecord(
      value as Record<string, unknown>,
      nullable,
      schema,
      ctx,
      selections,
    );
  }
  return value;
}

function materializeObjectRecord(
  record: Record<string, unknown>,
  objectType: ReturnType<GraphQLSchema['getType']> | null,
  schema: GraphQLSchema,
  ctx: MaterializeCtx,
  selections?: readonly SelectionNode[],
): Record<string, unknown> {
  const proto = Object.getPrototypeOf(record);
  if (proto != null && proto !== Object.prototype) {
    return record;
  }
  const fields =
    objectType && (isObjectType(objectType) || isInterfaceType(objectType))
      ? objectType.getFields()
      : null;
  const runtimeTypename =
    objectType && isObjectType(objectType)
      ? objectType.name
      : typeof record[ctx.typenameAlias] === 'string'
        ? (record[ctx.typenameAlias] as string)
        : typeof record.__typename === 'string'
          ? record.__typename
          : undefined;
  const keyToField = responseKeyToFieldNameMap(selections, ctx.fragments, schema, runtimeTypename);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (isInjectResponseKey(key, ctx.keyAliasPrefix, ctx.typenameAlias)) {
      // Decoded below onto the GraphQL field name.
      continue;
    }
    const child = record[key];
    // Prefer the schema field named by the client selection (handles aliases
    // like `details: meta` where the response key matches a different field).
    const schemaFieldName = keyToField?.get(key) ?? key;
    const fieldDef = fields?.[schemaFieldName];
    if (fieldDef) {
      const childSelections = childSelectionsForResponseKey(
        selections,
        key,
        ctx.fragments,
        schema,
        runtimeTypename,
      );
      out[key] = materializeAlongOutputType(child, schema, fieldDef.type, ctx, childSelections);
    } else {
      // Unknown response key: keep as-is (do not walk opaque bags).
      out[key] = child;
    }
  }
  if (typeof record[ctx.typenameAlias] === 'string') {
    out.__typename = record[ctx.typenameAlias];
  }
  for (const key of Object.keys(record)) {
    if (!key.startsWith(ctx.keyAliasPrefix)) {
      continue;
    }
    const fieldName = decodePubSubPublishKeyAlias(key, ctx.keyAliasPrefix);
    if (!fieldName) {
      continue;
    }
    const injectedValue = record[key];
    const fieldDef = fields?.[fieldName];
    const materializedInjected = fieldDef
      ? materializeAlongOutputType(injectedValue, schema, fieldDef.type, ctx, undefined)
      : injectedValue;
    // Leaf / custom scalar injects replace any client alias value (e.g. meta:
    // otherMeta) instead of deep-merging plain JSON objects.
    if (fieldDef && isLeafType(getNamedType(fieldDef.type))) {
      out[fieldName] = materializedInjected;
    } else {
      out[fieldName] =
        out[fieldName] === undefined
          ? materializedInjected
          : mergePreferIncoming(out[fieldName], materializedInjected);
    }
  }
  return out;
}

function isInjectResponseKey(key: string, keyAliasPrefix: string, typenameAlias: string): boolean {
  return key === typenameAlias || key.startsWith(keyAliasPrefix);
}

/**
 * Schema-free fallback: decode inject aliases on this object only. Non-inject
 * field values are copied as-is so custom-scalar JSON (including nested-style
 * lookalike keys) stays opaque. Inject alias values are materialized as their
 * own roots so composite key payloads still expand.
 */
function materializePlainObjectsWithInjects(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry =>
      materializePlainObjectsWithInjects(entry, keyAliasPrefix, typenameAlias),
    );
  }
  if (typeof value !== 'object' || value == null) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const hasInject = Object.keys(record).some(k =>
    isInjectResponseKey(k, keyAliasPrefix, typenameAlias),
  );
  if (!hasInject) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (isInjectResponseKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    out[key] = record[key];
  }
  if (typeof record[typenameAlias] === 'string') {
    out.__typename = record[typenameAlias];
  }
  for (const key of Object.keys(record)) {
    if (!key.startsWith(keyAliasPrefix)) {
      continue;
    }
    const fieldName = decodePubSubPublishKeyAlias(key, keyAliasPrefix);
    if (!fieldName) {
      continue;
    }
    const next = materializePlainObjectsWithInjects(record[key], keyAliasPrefix, typenameAlias);
    out[fieldName] =
      out[fieldName] === undefined ? next : mergePreferIncoming(out[fieldName], next);
  }
  return out;
}

/** Project a key stub from a (possibly injected) mutation field value. */
export function projectPubSubKeyStub(
  value: unknown,
  entityInfo: Record<string, SelectionSetNode> | undefined,
  keyAliasPrefix: string,
  typenameAlias: string,
  options?: MaterializeInjectedPubSubKeysOptions & { retainTypename?: boolean },
): unknown {
  if (value == null) {
    return value;
  }
  const materialized = materializeInjectedPubSubKeys(value, keyAliasPrefix, typenameAlias, {
    schema: options?.schema,
    outputType: options?.outputType,
  });
  const keySet = unionEntityKeySelectionSet(entityInfo);
  if (!keySet) {
    return omitTopLevelTypename(materialized);
  }
  const projected = projectSelectionSetLocal(materialized, keySet);
  // Abstract publishes need `__typename` on the stub (injected alias or runtime
  // typename). Concrete keyed stubs stay keys-only.
  if (
    options?.retainTypename &&
    projected &&
    typeof projected === 'object' &&
    !Array.isArray(projected)
  ) {
    const record = materialized as Record<string, unknown>;
    const fromAlias =
      value &&
      typeof value === 'object' &&
      typeof (value as Record<string, unknown>)[typenameAlias] === 'string'
        ? ((value as Record<string, unknown>)[typenameAlias] as string)
        : undefined;
    const typename =
      fromAlias ?? (typeof record.__typename === 'string' ? record.__typename : undefined);
    if (typename) {
      (projected as Record<string, unknown>).__typename = typename;
    }
  }
  return projected;
}

/** Drop a top-level gateway `__typename` from a full publish payload. */
function omitTopLevelTypename(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const { __typename: _ignored, ...rest } = value as Record<string, unknown>;
  return rest;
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
  // Use runtime typename for inline-fragment matching only; do not copy it onto
  // key stubs unless the key selection set itself asks for `__typename`.
  const runtimeTypename =
    typeof record.__typename === 'string' ? (record.__typename as string) : undefined;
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
        runtimeTypename != null &&
        runtimeTypename !== selection.typeCondition.name.value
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

export { topLevelFieldNames };
