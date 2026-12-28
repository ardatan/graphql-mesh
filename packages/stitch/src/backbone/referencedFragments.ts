import {
  Kind,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';

const filterCaches = new WeakMap<object, WeakMap<GraphQLSchema, Map<string, string | null>>>();

/** Filtered fragment names for one plan's fragment map and one subgraph schema. */
export function fragmentFilterCache(
  fragments: object,
  schema: GraphQLSchema,
): Map<string, string | null> {
  let bySchema = filterCaches.get(fragments);
  if (!bySchema) {
    bySchema = new WeakMap();
    filterCaches.set(fragments, bySchema);
  }
  let cache = bySchema.get(schema);
  if (!cache) {
    cache = new Map();
    bySchema.set(schema, cache);
  }
  return cache;
}

export function fragmentFilterCacheKey(
  fragmentName: string,
  typeName: string,
  provided: boolean,
): string {
  return `${fragmentName}\0${typeName}\0${provided ? 1 : 0}`;
}

/** Add the fragment definitions a document still spreads, including nested spreads. */
export function documentWithReferencedFragments(
  document: DocumentNode,
  fragments: Record<string, FragmentDefinitionNode>,
): DocumentNode {
  const needed = new Set<string>();
  const visit = (selectionSet: SelectionSetNode | undefined) => {
    if (!selectionSet) {
      return;
    }
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        if (!needed.has(selection.name.value)) {
          needed.add(selection.name.value);
          visit(fragments[selection.name.value]?.selectionSet);
        }
        continue;
      }
      if (selection.kind === Kind.FIELD || selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet);
      }
    }
  };
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) {
      visit(definition.selectionSet);
    } else if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      needed.add(definition.name.value);
      visit(definition.selectionSet);
    }
  }
  if (!needed.size) {
    return document;
  }
  const present = new Set(
    document.definitions
      .filter(definition => definition.kind === Kind.FRAGMENT_DEFINITION)
      .map(definition => definition.name.value),
  );
  const added: FragmentDefinitionNode[] = [];
  for (const name of needed) {
    const fragment = fragments[name];
    if (fragment && !present.has(name)) {
      added.push(fragment);
    }
  }
  if (!added.length) {
    return document;
  }
  return { ...document, definitions: [...document.definitions, ...added] };
}
