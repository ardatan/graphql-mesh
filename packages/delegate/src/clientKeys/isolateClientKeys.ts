import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { StitchingInfo } from '../types.js';
import type { ClientResponseKeys } from './clientResponseKeys.js';
import { getDependencyFieldIndex } from './dependencyFields.js';
import { addFieldUse, fieldsToRename, type FieldUsesByKey } from './reusedKeys.js';

export const CLIENT_KEY_ALIAS_PREFIX = '__stitch_alias_';

type Fragments = Record<string, FragmentDefinitionNode>;

/** Client response names that hold another field than the dependency of that name. */
export interface ClientKeyClashes {
  /**
   * Response name -> clashing field -> the name Stitching uses instead. Two fields get
   * two names, because the same entity can be selected in several places.
   */
  internalKeys: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Fragments spread at the operation root. Their own fields keep their names. */
  rootFragments: ReadonlySet<string>;
  /**
   * Root fragments that are also spread below a field. Each such spread gets its
   * own copy, because the fields inside are renamed there and not at the root.
   */
  nestedRootFragments: ReadonlyMap<string, string>;
  /** Internal name -> client name, for the projection and error paths. */
  clientResponseKeys: ClientResponseKeys;
}

export function responseKeyOf(node: FieldNode): string {
  return node.alias?.value ?? node.name.value;
}

/** `id: id`. The planner reads any alias as another field, so it must see `id`. */
function hasOwnNameAsAlias(node: FieldNode): boolean {
  return node.alias != null && node.alias.value === node.name.value;
}

/** Input object fields in name order. GraphQL treats two orders as the same value. */
function canonicalValue(value: ValueNode): string {
  if (value.kind === Kind.OBJECT) {
    const fields = [...value.fields].sort((left, right) =>
      left.name.value < right.name.value ? -1 : left.name.value > right.name.value ? 1 : 0,
    );
    return `{${fields.map(field => `${field.name.value}: ${canonicalValue(field.value)}`).join(', ')}}`;
  }
  if (value.kind === Kind.LIST) {
    return `[${value.values.map(canonicalValue).join(', ')}]`;
  }
  return print(value);
}

/** Selected field and its arguments, without the response name. */
export function fieldSignature(node: FieldNode): string {
  const args = node.arguments;
  if (!args?.length) {
    return node.name.value;
  }
  return `${node.name.value}(${args
    .map(arg => `${arg.name.value}: ${canonicalValue(arg.value)}`)
    .sort()
    .join(',')})`;
}

/** `__schema` and `__type` are answered by introspection, which copies the names it was given. */
function isIntrospectionField(node: FieldNode): boolean {
  return node.name.value === '__schema' || node.name.value === '__type';
}

function isIntrospectionType(typeName: string): boolean {
  return typeName.startsWith('__');
}

function collectRootFragments(selectionSet: SelectionSetNode, fragments: Fragments): Set<string> {
  const names = new Set<string>();
  const walk = (current: SelectionSetNode): void => {
    for (const selection of current.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[selection.name.value];
        if (fragment != null && !names.has(selection.name.value)) {
          names.add(selection.name.value);
          walk(fragment.selectionSet);
        }
      }
    }
  };
  walk(selectionSet);
  return names;
}

/**
 * Find client response names that Stitching also needs for itself on the same type,
 * as in `{ book { id: title } }` where `id` is the key of `Book`. Two fields
 * cannot share a response name, so one of them has to move. The same goes for a
 * name that stands for two fields of one entity, see {@link fieldsToRename}.
 *
 * Returns undefined when nothing has to change, which leaves the operation as it is.
 */
export function findClientKeyClashes(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode,
  fragments: Fragments,
): ClientKeyClashes | undefined {
  const dependencies = getDependencyFieldIndex(schema, stitchingInfo);
  const signaturesByKey = new Map<string, Set<string>>();
  const usedKeys = new Set<string>();
  const usesByKey: FieldUsesByKey = new Map();
  let hasOwnNameAlias = false;

  const takesDependencyName = (
    node: FieldNode,
    responseKey: string,
    parentType: GraphQLNamedType | undefined,
  ): boolean => {
    if (responseKey !== node.name.value) {
      // The type does not matter: one request can load several types, and their
      // selections share response names there.
      return responseKey === '__typename' || dependencies.names.has(responseKey);
    }
    if (
      parentType == null ||
      !(
        node.arguments?.length ||
        dependencies.hasArguments ||
        dependencies.aliasedNames.has(responseKey)
      )
    ) {
      return false;
    }
    const signature = fieldSignature(node);
    return (
      dependencies
        .forType(parentType)
        .get(responseKey)
        ?.some(dependency => fieldSignature(dependency) !== signature) ?? false
    );
  };

  const seenIntrospectionFragments = new Set<string>();
  const noteIntrospectionKeys = (selectionSet: SelectionSetNode): void => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        usedKeys.add(responseKeyOf(selection));
        if (selection.selectionSet) {
          noteIntrospectionKeys(selection.selectionSet);
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        noteIntrospectionKeys(selection.selectionSet);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        const fragment = fragments[name];
        if (fragment != null && !seenIntrospectionFragments.has(name)) {
          seenIntrospectionFragments.add(name);
          noteIntrospectionKeys(fragment.selectionSet);
        }
      }
    }
  };

  const walk = (
    selectionSet: SelectionSetNode,
    parentType: GraphQLNamedType | undefined,
    atRoot: boolean,
  ): void => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const condition = selection.typeCondition?.name.value;
        walk(
          selection.selectionSet,
          condition == null ? parentType : schema.getType(condition),
          atRoot,
        );
        continue;
      }
      if (selection.kind !== Kind.FIELD) {
        continue;
      }
      const responseKey = responseKeyOf(selection);
      usedKeys.add(responseKey);
      if (isIntrospectionField(selection)) {
        if (selection.selectionSet) {
          noteIntrospectionKeys(selection.selectionSet);
        }
        continue;
      }
      hasOwnNameAlias ||= !atRoot && hasOwnNameAsAlias(selection);
      if (!atRoot) {
        addFieldUse(usesByKey, responseKey, selection, parentType);
      }
      if (!atRoot && takesDependencyName(selection, responseKey, parentType)) {
        let signatures = signaturesByKey.get(responseKey);
        if (signatures == null) {
          signatures = new Set();
          signaturesByKey.set(responseKey, signatures);
        }
        signatures.add(fieldSignature(selection));
      }
      if (selection.selectionSet) {
        const field =
          isObjectType(parentType) || isInterfaceType(parentType)
            ? parentType.getFields()[selection.name.value]
            : undefined;
        walk(selection.selectionSet, field ? getNamedType(field.type) : undefined, false);
      }
    }
  };

  const rootFragments = collectRootFragments(operation.selectionSet, fragments);
  const nestedRootFragments = new Map<string, string>();
  const seenSpreads = new Set<string>();
  const noteNestedRootFragments = (selectionSet: SelectionSetNode, belowField: boolean): void => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        noteNestedRootFragments(selection.selectionSet, belowField);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        const seenKey = `${belowField ? '1' : '0'}:${name}`;
        if (seenSpreads.has(seenKey)) {
          continue;
        }
        seenSpreads.add(seenKey);
        if (belowField && rootFragments.has(name) && !nestedRootFragments.has(name)) {
          let copy = `${name}__stitch_nested`;
          while (fragments[copy] != null || nestedRootFragments.has(copy)) {
            copy += '_';
          }
          nestedRootFragments.set(name, copy);
        }
        const fragment = fragments[name];
        if (fragment != null) {
          noteNestedRootFragments(fragment.selectionSet, belowField);
        }
      } else if (selection.kind === Kind.FIELD && selection.selectionSet) {
        noteNestedRootFragments(selection.selectionSet, true);
      }
    }
  };
  noteNestedRootFragments(operation.selectionSet, false);
  for (const name in fragments) {
    noteNestedRootFragments(fragments[name]!.selectionSet, !rootFragments.has(name));
  }
  walk(operation.selectionSet, getDefinedRootType(schema, operation.operation), true);
  for (const name in fragments) {
    const fragment = fragments[name]!;
    if (isIntrospectionType(fragment.typeCondition.name.value)) {
      noteIntrospectionKeys(fragment.selectionSet);
      continue;
    }
    walk(
      fragment.selectionSet,
      schema.getType(fragment.typeCondition.name.value),
      rootFragments.has(name),
    );
  }
  for (const [responseKey, uses] of usesByKey) {
    // Aliases that take the name of a dependency are all renamed already.
    const renamed = signaturesByKey.has(responseKey)
      ? []
      : fieldsToRename(schema, responseKey, uses);
    if (renamed.length > 0) {
      signaturesByKey.set(responseKey, new Set(renamed.map(fieldSignature)));
    }
  }
  if (signaturesByKey.size === 0 && !hasOwnNameAlias) {
    return undefined;
  }

  const internalKeys = new Map<string, ReadonlyMap<string, string>>();
  const clientResponseKeys = new Map<string, string>();
  for (const [responseKey, signatures] of signaturesByKey) {
    const base = `${CLIENT_KEY_ALIAS_PREFIX}${responseKey}`;
    const bySignature = new Map<string, string>();
    let internalKey = base;
    let n = 0;
    for (const signature of signatures) {
      while (usedKeys.has(internalKey) || clientResponseKeys.has(internalKey)) {
        internalKey = `${base}_${++n}`;
      }
      bySignature.set(signature, internalKey);
      clientResponseKeys.set(internalKey, responseKey);
    }
    internalKeys.set(responseKey, bySignature);
  }
  return { internalKeys, rootFragments, nestedRootFragments, clientResponseKeys };
}

/**
 * Give every clashing client field its internal response name. Stitching then plans,
 * fetches and reads keys as if the client had picked a name of its own, and the
 * projection writes the client's name.
 */
export function isolateClientKeys(
  clashes: ClientKeyClashes,
  operation: OperationDefinitionNode,
  fragments: Fragments,
): { operation: OperationDefinitionNode; fragments: Fragments } {
  const renameField = (node: FieldNode, atRoot: boolean): FieldNode => {
    // Introspection copies its result as it is, so its fields keep the names the client used.
    const selectionSet =
      node.selectionSet &&
      (isIntrospectionField(node)
        ? node.selectionSet
        : renameSelectionSet(node.selectionSet, false));
    const internalKey =
      atRoot || isIntrospectionField(node)
        ? undefined
        : clashes.internalKeys.get(responseKeyOf(node))?.get(fieldSignature(node));
    let alias = node.alias;
    if (internalKey != null) {
      alias = { kind: Kind.NAME, value: internalKey };
    } else if (!atRoot && !isIntrospectionField(node) && hasOwnNameAsAlias(node)) {
      alias = undefined;
    }
    return alias === node.alias && selectionSet === node.selectionSet
      ? node
      : { ...node, alias, selectionSet };
  };
  const renameSelectionSet = (
    selectionSet: SelectionSetNode,
    atRoot: boolean,
  ): SelectionSetNode => {
    let changed = false;
    const selections = selectionSet.selections.map(selection => {
      let renamed = selection;
      if (selection.kind === Kind.FIELD) {
        renamed = renameField(selection, atRoot);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        const nested = renameSelectionSet(selection.selectionSet, atRoot);
        renamed =
          nested === selection.selectionSet ? selection : { ...selection, selectionSet: nested };
      } else if (selection.kind === Kind.FRAGMENT_SPREAD && !atRoot) {
        const copy = clashes.nestedRootFragments.get(selection.name.value);
        if (copy != null) {
          renamed = { ...selection, name: { kind: Kind.NAME, value: copy } };
        }
      }
      changed ||= renamed !== selection;
      return renamed;
    });
    return changed ? { ...selectionSet, selections } : selectionSet;
  };

  const renamedFragments: Fragments = Object.create(null);
  for (const name in fragments) {
    const fragment = fragments[name]!;
    if (isIntrospectionType(fragment.typeCondition.name.value)) {
      renamedFragments[name] = fragment;
      continue;
    }
    const selectionSet = renameSelectionSet(fragment.selectionSet, clashes.rootFragments.has(name));
    renamedFragments[name] =
      selectionSet === fragment.selectionSet ? fragment : { ...fragment, selectionSet };
    const copy = clashes.nestedRootFragments.get(name);
    if (copy != null) {
      renamedFragments[copy] = {
        ...fragment,
        name: { kind: Kind.NAME, value: copy },
        selectionSet: renameSelectionSet(fragment.selectionSet, false),
      };
    }
  }
  return {
    operation: { ...operation, selectionSet: renameSelectionSet(operation.selectionSet, true) },
    fragments: renamedFragments,
  };
}
