import {
  Kind,
  visit,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';

type FragmentLike = { selectionSet: SelectionSetNode };

/** How many extra selections expanding repeated fragment spreads may add. */
const EXPANSION_BUDGET = 512;

const sharing = new WeakMap<object, boolean>();

/**
 * Whether named fragments should stay spreads. Expanding them is the default, because the
 * rest of planning reads inline selections. A chain that spreads the next fragment twice
 * doubles with every link, so such fragments stay shared.
 */
export function sharesFragments(fragments: Record<string, FragmentLike>): boolean {
  let shared = sharing.get(fragments);
  if (shared === undefined) {
    shared = expansionIsLarge(fragments);
    sharing.set(fragments, shared);
  }
  return shared;
}

/** Use the same choice for a second map of the same fragments. */
export function shareFragmentsLike(fragments: object, like: Record<string, FragmentLike>): void {
  sharing.set(fragments, sharesFragments(like));
}

function expansionIsLarge(fragments: Record<string, FragmentLike>): boolean {
  const names = Object.keys(fragments);
  if (!names.length) {
    return false;
  }
  const expanded = new Map<string, number>();
  let unique = 0;
  const sizeOf = (name: string): number => {
    const known = expanded.get(name);
    if (known !== undefined) {
      return known;
    }
    const fragment = fragments[name];
    if (!fragment) {
      return 0;
    }
    expanded.set(name, 0);
    const count = (selectionSet: SelectionSetNode): number => {
      let total = 0;
      for (const selection of selectionSet.selections) {
        unique++;
        total++;
        if (selection.kind === Kind.FRAGMENT_SPREAD) {
          total += sizeOf(selection.name.value);
        } else if (selection.selectionSet) {
          total += count(selection.selectionSet);
        }
      }
      return Math.min(total, Number.MAX_SAFE_INTEGER);
    };
    const size = count(fragment.selectionSet);
    expanded.set(name, size);
    return size;
  };
  let largest = 0;
  for (const name of names) {
    largest = Math.max(largest, sizeOf(name));
  }
  return largest - unique > EXPANSION_BUDGET;
}

type FilterCache = {
  bySchema: WeakMap<GraphQLSchema, WeakMap<object, Map<string, string | null>>>;
  next: number;
};

const filterCaches = new WeakMap<object, FilterCache>();
const NO_PROVIDED = {};

function cacheOf(fragments: object): FilterCache {
  let cache = filterCaches.get(fragments);
  if (!cache) {
    cache = { bySchema: new WeakMap(), next: 0 };
    filterCaches.set(fragments, cache);
  }
  return cache;
}

/** Filtered fragment names for one plan's fragment map, subgraph schema and `@provides` filter. */
export function fragmentFilterCache(
  fragments: object,
  schema: GraphQLSchema,
  provided: object | undefined,
): Map<string, string | null> {
  const { bySchema } = cacheOf(fragments);
  let byProvided = bySchema.get(schema);
  if (!byProvided) {
    byProvided = new WeakMap();
    bySchema.set(schema, byProvided);
  }
  const scope = provided ?? NO_PROVIDED;
  let names = byProvided.get(scope);
  if (!names) {
    names = new Map();
    byProvided.set(scope, names);
  }
  return names;
}

export function nextFilteredFragmentName(fragments: Record<string, unknown>): string {
  const cache = cacheOf(fragments);
  let name = `_stitchDoc${cache.next++}`;
  while (fragments[name] != null) {
    name = `_stitchDoc${cache.next++}`;
  }
  return name;
}

function referencedFragments(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
): FragmentDefinitionNode[] {
  const found: FragmentDefinitionNode[] = [];
  const needed = new Set<string>();
  const walk = (set: SelectionSetNode | undefined) => {
    if (!set) {
      return;
    }
    for (const selection of set.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        if (!needed.has(name)) {
          needed.add(name);
          const fragment = fragments[name];
          if (fragment) {
            found.push(fragment);
            walk(fragment.selectionSet);
          }
        }
        continue;
      }
      walk(selection.selectionSet);
    }
  };
  walk(selectionSet);
  return found;
}

function variablesOf(fragments: readonly FragmentDefinitionNode[]): Set<string> {
  const used = new Set<string>();
  for (const fragment of fragments) {
    visit(fragment, {
      Variable(variable) {
        used.add(variable.name.value);
      },
    });
  }
  return used;
}

/**
 * Add the fragment definitions a document still spreads, including nested spreads, and
 * declare the client variables those fragments use.
 */
export function withReferencedFragments(
  document: DocumentNode,
  variableNames: readonly string[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  clientDefinitions: readonly VariableDefinitionNode[] | undefined,
): { document: DocumentNode; variableNames: readonly string[] | undefined } {
  if (!sharesFragments(fragments)) {
    return { document, variableNames };
  }
  const operation = document.definitions.find(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (!operation) {
    return { document, variableNames };
  }
  const present = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      present.set(definition.name.value, definition);
    }
  }
  const referenced = referencedFragments(
    operation.selectionSet,
    present.size ? { ...fragments, ...Object.fromEntries(present) } : fragments,
  );
  const added = referenced.filter(fragment => !present.has(fragment.name.value));
  if (!added.length) {
    return { document, variableNames };
  }
  const used = variablesOf(added);
  const declared = new Set(
    (operation.variableDefinitions ?? []).map(def => def.variable.name.value),
  );
  const extra = (clientDefinitions ?? []).filter(def => {
    const name = def.variable.name.value;
    return used.has(name) && !declared.has(name);
  });
  const nextOperation = extra.length
    ? { ...operation, variableDefinitions: [...(operation.variableDefinitions ?? []), ...extra] }
    : operation;
  return {
    document: {
      ...document,
      definitions: [
        ...document.definitions.map(definition =>
          definition === operation ? nextOperation : definition,
        ),
        ...added,
      ],
    },
    variableNames: extra.length
      ? [...(variableNames ?? []), ...extra.map(def => def.variable.name.value)]
      : variableNames,
  };
}

/**
 * The fragments of `source` that `selectionSet` spreads, and the variables they use. For a
 * document cut out of a larger one.
 */
export function fragmentsUsedBy(
  source: DocumentNode,
  selectionSet: SelectionSetNode,
): { fragments: FragmentDefinitionNode[]; variables: Set<string> } {
  const available: Record<string, FragmentDefinitionNode> = Object.create(null);
  for (const definition of source.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      available[definition.name.value] = definition;
    }
  }
  const fragments = referencedFragments(selectionSet, available);
  return { fragments, variables: variablesOf(fragments) };
}
