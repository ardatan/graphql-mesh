import {
  getDirectiveValues,
  GraphQLError,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  Kind,
  type DocumentNode,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';

const MAX_EXPANDED_SELECTIONS = 10_000;

export class RateLimitExpansionError extends GraphQLError {
  constructor(node: SelectionNode) {
    super(`Rate limit query expansion exceeds ${MAX_EXPANDED_SELECTIONS} selections`, {
      nodes: [node],
      extensions: { code: 'RATE_LIMIT_QUERY_TOO_COMPLEX', http: { status: 400 } },
    });
  }
}

// Inline named fragments so each field is visited at its response ancestry,
// including when a fragment is reused under different aliases.
export function getExecutionDocument(
  document: DocumentNode,
  variables: Parameters<typeof getDirectiveValues>[2],
): DocumentNode {
  const fragments = new Map<string, FragmentDefinitionNode>();
  const seenSpreads = new Set<string>();
  let remainingSelections = MAX_EXPANDED_SELECTIONS;
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }

  function expand(
    selectionSet: SelectionSetNode,
    ancestors: ReadonlySet<string>,
    path: readonly string[],
  ): SelectionSetNode {
    const selections: SelectionNode[] = [];
    for (const selection of selectionSet.selections) {
      if (remainingSelections-- <= 0) {
        throw new RateLimitExpansionError(selection);
      }
      if (
        getDirectiveValues(GraphQLSkipDirective, selection, variables)?.if === true ||
        getDirectiveValues(GraphQLIncludeDirective, selection, variables)?.if === false
      ) {
        continue;
      }
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        const key = JSON.stringify([path, name]);
        if (fragment && !ancestors.has(name) && !seenSpreads.has(key)) {
          seenSpreads.add(key);
          selections.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: selection.directives,
            selectionSet: expand(fragment.selectionSet, new Set([...ancestors, name]), path),
          });
        }
      } else {
        selections.push(
          selection.selectionSet
            ? {
                ...selection,
                selectionSet: expand(
                  selection.selectionSet,
                  ancestors,
                  selection.kind === Kind.FIELD
                    ? [...path, selection.alias?.value ?? selection.name.value]
                    : path,
                ),
              }
            : selection,
        );
      }
    }
    return { ...selectionSet, selections };
  }

  return {
    ...document,
    definitions: document.definitions.flatMap(definition =>
      definition.kind === Kind.OPERATION_DEFINITION
        ? [{ ...definition, selectionSet: expand(definition.selectionSet, new Set(), []) }]
        : [],
    ),
  };
}
