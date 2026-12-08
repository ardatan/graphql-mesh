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
  isInterfaceType,
  isLeafType,
  isObjectType,
  isRequiredArgument,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import {
  encodePubSubPublishKeyAlias,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
} from '../aliases.js';
import {
  allocateNonConflictingPrefix,
  buildKeyPathFieldNodes,
  collectClientResponseKeys,
  hasUnconditionalUnaliasedField,
  selectionSetToPaths,
  type InjectPubSubPublishKeysResult,
} from '../entityMap.js';
import {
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
