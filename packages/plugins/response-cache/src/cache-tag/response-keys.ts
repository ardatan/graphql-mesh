import type {
  DocumentNode,
  FragmentDefinitionNode,
  GraphQLSchema,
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
import { CACHE_TAG_KEY_ALIAS_PREFIX, CACHE_TAG_TYPENAME_ALIAS } from './template.js';

export function inspectOperationDocument(
  document: DocumentNode,
  operation: ReturnType<typeof getOperationAST>,
): {
  reachableFragments: Set<string>;
  hasIncremental: boolean;
  clientResponseKeys: Set<string>;
} {
  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }
  const reachableFragments = new Set<string>();
  const clientResponseKeys = new Set<string>();
  let hasIncremental = false;

  const inspect = (node: SelectionSetNode) => {
    visit(node, {
      Directive(dir) {
        if (dir.name.value === 'defer' || dir.name.value === 'stream') {
          hasIncremental = true;
        }
      },
      Field(field) {
        clientResponseKeys.add(field.alias?.value ?? field.name.value);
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
  return { reachableFragments, hasIncremental, clientResponseKeys };
}

export function allocateNonConflictingAliases(clientResponseKeys: Set<string>): {
  keyAliasPrefix: string;
  typenameAlias: string;
} {
  let keyAliasPrefix = CACHE_TAG_KEY_ALIAS_PREFIX;
  let suffix = 0;
  while ([...clientResponseKeys].some(key => key.startsWith(keyAliasPrefix))) {
    keyAliasPrefix = `${CACHE_TAG_KEY_ALIAS_PREFIX}${suffix++}_`;
  }

  let typenameAlias = CACHE_TAG_TYPENAME_ALIAS;
  let typeSuffix = 0;
  while (clientResponseKeys.has(typenameAlias)) {
    typenameAlias = `${CACHE_TAG_TYPENAME_ALIAS}_${typeSuffix++}`;
  }

  return { keyAliasPrefix, typenameAlias };
}

/**
 * Map `parentObjectTypeName -> responseKey -> Set<schemaFieldName>` for all fields
 * selected in the active operation and its reachable fragments.
 */
export function collectResponseKeyFieldNames(
  document: DocumentNode,
  schema: GraphQLSchema,
  operationName?: string | null,
): Map<string, Map<string, Set<string>>> {
  const result = new Map<string, Map<string, Set<string>>>();
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation) {
    return result;
  }

  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }

  const reachableFragments = new Set<string>();
  const collectFragments = (selSet: SelectionSetNode) => {
    visit(selSet, {
      FragmentSpread(spread) {
        const name = spread.name.value;
        if (reachableFragments.has(name)) {
          return;
        }
        const frag = fragmentsByName.get(name);
        if (frag) {
          reachableFragments.add(name);
          collectFragments(frag.selectionSet);
        }
      },
    });
  };
  collectFragments(operation.selectionSet);

  const addMapping = (typeName: string, responseKey: string, fieldName: string) => {
    let byKey = result.get(typeName);
    if (!byKey) {
      byKey = new Map();
      result.set(typeName, byKey);
    }
    let fields = byKey.get(responseKey);
    if (!fields) {
      fields = new Set();
      byKey.set(responseKey, fields);
    }
    fields.add(fieldName);
  };

  const typeInfo = new TypeInfo(schema);
  visit(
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
      Field(node) {
        const fieldName = node.name.value;
        if (fieldName.startsWith('__')) {
          return;
        }
        const responseKey = node.alias?.value ?? fieldName;
        const parentType = typeInfo.getParentType();
        if (!parentType) {
          return;
        }
        if (isObjectType(parentType)) {
          addMapping(parentType.name, responseKey, fieldName);
        } else if (isInterfaceType(parentType) || isUnionType(parentType)) {
          for (const possible of schema.getPossibleTypes(parentType)) {
            addMapping(possible.name, responseKey, fieldName);
          }
        }
      },
    }),
  );

  return result;
}
