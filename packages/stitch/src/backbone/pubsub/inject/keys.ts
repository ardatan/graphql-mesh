import type {
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  getOperationAST,
  isAbstractType,
  isObjectType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import {
  encodePubSubPublishKeyAlias,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
} from '../aliases.js';
import {
  allocateNonConflictingPrefix,
  buildAliasedKeyFieldNodes,
  buildKeyPathFieldNodes,
  collectClientResponseKeys,
  collectKeyFieldNodes,
  hasMatchingUnconditionalField,
  hasUnconditionalUnaliasedField,
  type InjectPubSubPublishKeysResult,
} from '../entityMap.js';
import {
  fieldDefinesPubSubPublish,
  filterKeySetToObjectType,
  fragmentTreeHasPubSubPublish,
  publishFieldHintKey,
  selectionsHaveNestedPubSubPublish,
  type PubSubPublishKeyHints,
} from './hints.js';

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
    /** `OwnerType.fieldName` site keys for explicit selection sources. */
    siteKeys: string[];
  };
  type ImplPublishBinding = {
    implName: string;
    siteKey: string;
    returns: Set<string>;
  };
  const publishReturnStack: Array<PublishFrame | null> = [];
  /** Abstract-parent fields whose inject must stay under implementer type conditions. */
  const pendingImplScopedFields = new Map<FieldNode, ImplPublishBinding[]>();
  /**
   * Bindings for the current Field enter/leave pair. Nested SelectionSet edits
   * clone the enclosing FieldNode, so identity stored on enter misses on the
   * parent SelectionSet leave — re-key from Field.leave with the rewritten node.
   */
  const pendingImplScopedStack: Array<ImplPublishBinding[] | null> = [];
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

  const addReturnsForFieldType = (
    returns: Set<string>,
    fieldType: ReturnType<typeof getNamedType>,
  ) => {
    if (!fieldType) {
      return;
    }
    if (isAbstractType(fieldType)) {
      for (const t of schema.getPossibleTypes(fieldType)) {
        returns.add(t.name);
      }
    } else {
      returns.add(fieldType.name);
    }
  };

  /** Key fields (with args) plus argument-free extras for a concrete return. */
  const injectFieldsForType = (
    typeName: string,
    selections: readonly SelectionNode[],
    keyAliasPrefix: string,
    existingAliases?: Set<string>,
  ): FieldNode[] => {
    const injected: FieldNode[] = [];
    const keySet = hints.keyedReturnTypes.get(typeName);
    if (keySet) {
      const needed = collectKeyFieldNodes(keySet).filter(
        field => !hasMatchingUnconditionalField(selections, field),
      );
      injected.push(
        ...buildAliasedKeyFieldNodes(needed, typeName, keyAliasPrefix, existingAliases),
      );
    }
    const frame = currentPublishFrame();
    const extraNames = new Set<string>();
    for (const siteKey of frame?.siteKeys ?? []) {
      for (const name of hints.extraFieldsByPublishField.get(siteKey)?.get(typeName) ?? []) {
        extraNames.add(name);
      }
    }
    const extraPaths: string[][] = [];
    for (const name of extraNames) {
      if (hasUnconditionalUnaliasedField(selections, name)) {
        continue;
      }
      if (injected.some(f => f.name.value === name && !f.arguments?.length)) {
        continue;
      }
      extraPaths.push([name]);
    }
    if (extraPaths.length) {
      injected.push(
        ...buildKeyPathFieldNodes(extraPaths, typeName, keyAliasPrefix, existingAliases),
      );
    }
    return injected;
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

  const withScopedFrame = <T>(binding: ImplPublishBinding, fn: () => T): T => {
    publishReturnStack.push({
      returns: binding.returns,
      siteKeys: [binding.siteKey],
    });
    try {
      return fn();
    } finally {
      publishReturnStack.pop();
    }
  };

  const injectScopedFieldSelection = (
    field: FieldNode,
    binding: ImplPublishBinding,
    returnType: ReturnType<typeof getNamedType>,
  ): FieldNode => {
    if (!field.selectionSet || !returnType) {
      return field;
    }
    return withScopedFrame(binding, () => {
      if (isObjectType(returnType) && binding.returns.has(returnType.name)) {
        const existingAliases = new Set<string>();
        for (const sel of field.selectionSet!.selections) {
          if (sel.kind === Kind.FIELD && sel.alias) {
            existingAliases.add(sel.alias.value);
          }
        }
        const injected = injectFieldsForType(
          returnType.name,
          field.selectionSet!.selections,
          keyAliasPrefix,
          existingAliases,
        );
        if (!injected.length) {
          return field;
        }
        return {
          ...field,
          selectionSet: {
            ...field.selectionSet!,
            selections: [...field.selectionSet!.selections, ...injected],
          },
        };
      }
      if (isAbstractType(returnType)) {
        const extraFragments: InlineFragmentNode[] = [];
        for (const concrete of schema.getPossibleTypes(returnType)) {
          if (!binding.returns.has(concrete.name)) {
            continue;
          }
          const injected = injectFieldsForType(
            concrete.name,
            field.selectionSet!.selections,
            keyAliasPrefix,
          );
          if (!injected.length) {
            continue;
          }
          extraFragments.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: {
              kind: Kind.NAMED_TYPE,
              name: { kind: Kind.NAME, value: concrete.name },
            },
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [typenameFieldNode(), ...injected],
            },
          });
        }
        if (!extraFragments.length) {
          return field;
        }
        return {
          ...field,
          selectionSet: {
            ...field.selectionSet!,
            selections: [...field.selectionSet!.selections, ...extraFragments],
          },
        };
      }
      return field;
    });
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

          // Skip only the operation root selection set. A nested return typed
          // as Query/Mutation/Subscription with an active publish frame still
          // needs configured source injection.
          if (!parentType || node === operation.selectionSet) {
            if (leavingAbstract) {
              abstractDepthsNeedingTypename.delete(abstractSelectionDepth);
              abstractSelectionDepth -= 1;
            }
            return undefined;
          }

          let nextSelections = node.selections as SelectionNode[];
          let replaced = false;

          if (isObjectType(parentType)) {
            if (allowedReturns && allowedReturns.has(parentType.name)) {
              const existingAliases = new Set<string>();
              for (const sel of node.selections) {
                if (sel.kind === Kind.FIELD && sel.alias) {
                  existingAliases.add(sel.alias.value);
                }
              }
              const injectedFields = injectFieldsForType(
                parentType.name,
                node.selections,
                keyAliasPrefix,
                existingAliases,
              );
              if (injectedFields.length) {
                nextSelections = [...nextSelections, ...injectedFields];
                replaced = true;
              }
            }
          } else if (isAbstractType(parentType)) {
            // Expand implementer-only `@pubsubPublish` fields under type
            // conditions so Product.notice injects do not run for User.notice.
            const expanded: SelectionNode[] = [];
            let didExpandImplScoped = false;
            for (const sel of nextSelections) {
              if (sel.kind !== Kind.FIELD || !pendingImplScopedFields.has(sel)) {
                expanded.push(sel);
                continue;
              }
              didExpandImplScoped = true;
              const bindings = pendingImplScopedFields.get(sel)!;
              pendingImplScopedFields.delete(sel);
              const byImpl = new Map(bindings.map(b => [b.implName, b]));
              for (const concrete of schema.getPossibleTypes(parentType)) {
                const binding = byImpl.get(concrete.name);
                const implField = concrete.getFields()[sel.name.value];
                let fieldSel: FieldNode = sel;
                if (binding && implField) {
                  fieldSel = injectScopedFieldSelection(sel, binding, getNamedType(implField.type));
                }
                expanded.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  selectionSet: {
                    kind: Kind.SELECTION_SET,
                    selections: [fieldSel],
                  },
                });
              }
            }
            if (didExpandImplScoped) {
              nextSelections = expanded;
              replaced = true;
            }

            const extraFragments: InlineFragmentNode[] = [];
            if (allowedReturns) {
              const possibleTypes = schema.getPossibleTypes(parentType);
              for (const concrete of possibleTypes) {
                if (!allowedReturns.has(concrete.name)) {
                  continue;
                }
                const injectedFields = injectFieldsForType(
                  concrete.name,
                  nextSelections,
                  keyAliasPrefix,
                );
                if (!injectedFields.length) {
                  continue;
                }
                const fragSelections: SelectionNode[] = [typenameFieldNode(), ...injectedFields];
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
              (needsAncestorTypename || extraFragments.length > 0 || didExpandImplScoped) &&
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
          const parentType = typeInfo.getParentType();
          const returns = new Set<string>();
          const siteKeys: string[] = [];
          const ifaceHasPublish = !!(fieldDef && fieldDefinesPubSubPublish(fieldDef));
          if (ifaceHasPublish) {
            addReturnsForFieldType(returns, getNamedType(fieldDef!.type));
            siteKeys.push(publishFieldHintKey(parentType?.name ?? '', node.name.value));
          }
          if (parentType && isAbstractType(parentType)) {
            const bindings: ImplPublishBinding[] = [];
            for (const impl of schema.getPossibleTypes(parentType)) {
              const implField = impl.getFields()[node.name.value];
              if (!implField || !fieldDefinesPubSubPublish(implField)) {
                continue;
              }
              const implReturns = new Set<string>();
              addReturnsForFieldType(implReturns, getNamedType(implField.type));
              const siteKey = publishFieldHintKey(impl.name, node.name.value);
              bindings.push({
                implName: impl.name,
                siteKey,
                returns: implReturns,
              });
              if (ifaceHasPublish) {
                // Interface field already publishes: keep shared return inject.
                for (const name of implReturns) {
                  returns.add(name);
                }
                if (!siteKeys.includes(siteKey)) {
                  siteKeys.push(siteKey);
                }
              }
            }
            if (bindings.length && !ifaceHasPublish) {
              // Defer inject until abstract SelectionSet leave expands
              // `... on Product { notice { … } }` / `... on User { notice { … } }`.
              // Map key is applied on leave so nested AST rewrites stay linked.
              pendingImplScopedStack.push(bindings);
              markEnclosingAbstractsForTypename();
              publishReturnStack.push(null);
              return undefined;
            }
          }
          pendingImplScopedStack.push(null);
          if (siteKeys.length) {
            frame = { returns, siteKeys };
            markEnclosingAbstractsForTypename();
          }
          publishReturnStack.push(frame);
          return undefined;
        },
        leave(node) {
          publishReturnStack.pop();
          const bindings = pendingImplScopedStack.pop();
          if (bindings) {
            // Parent SelectionSet leave sees this (possibly rewritten) FieldNode.
            pendingImplScopedFields.set(node, bindings);
          }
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
