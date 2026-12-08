import type {
  DocumentNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLSchema,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isObjectType,
  isRequiredArgument,
  Kind,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { mergeSelectionSets } from '../aliases.js';
import type { PubSubEntityResolutionMap } from '../entityMap.js';
import { sourceFieldsFromPubSubSelection, unionEntityKeySelectionSet } from '../entityMap.js';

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

export function publishFieldHintKey(parentTypeName: string, fieldName: string): string {
  return `${parentTypeName}.${fieldName}`;
}

/** Keep only key fields that exist on the concrete member type. */
export function filterKeySetToObjectType(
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

export function fieldDefinesPubSubPublish(fieldDef: unknown): boolean {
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
export function fragmentTreeHasPubSubPublish(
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

export function selectionsHaveNestedPubSubPublish(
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
      if (isInterfaceType(parentType)) {
        for (const impl of schema.getPossibleTypes(parentType)) {
          const implField = impl.getFields()[selection.name.value];
          if (fieldDefinesPubSubPublish(implField)) {
            return true;
          }
        }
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
