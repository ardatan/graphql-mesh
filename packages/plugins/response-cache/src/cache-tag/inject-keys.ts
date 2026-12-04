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
  getOperationAST,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import type { SchemaCacheTagHints } from './schema-hints.js';
import { CACHE_TAG_KEY_ALIAS_PREFIX, CACHE_TAG_TYPENAME_ALIAS } from './template.js';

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
