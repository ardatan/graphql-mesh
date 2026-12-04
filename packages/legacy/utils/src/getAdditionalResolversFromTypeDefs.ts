import type { DocumentNode } from 'graphql';
import { Kind, parse, visit } from 'graphql';

export const RESOLVE_TO_DIRECTIVE_DEFINITION = /* GraphQL */ `
  scalar ResolveToSourceArgs
  directive @resolveTo(
    requiredSelectionSet: String
    sourceName: String
    sourceTypeName: String
    sourceFieldName: String
    sourceSelectionSet: String
    sourceArgs: ResolveToSourceArgs
    keyField: String
    keysArg: String
    valueKeyField: String
    pubsubTopic: String
    filterBy: String
    additionalArgs: ResolveToSourceArgs
    result: String
    resultType: String
  ) on FIELD_DEFINITION
`;

export function hasResolveToDirective(
  additionalTypeDefs: readonly DocumentNode[] | undefined,
): boolean {
  if (!additionalTypeDefs?.length) {
    return false;
  }
  let found = false;
  for (const typeDefs of additionalTypeDefs) {
    visit(typeDefs, {
      [Kind.FIELD_DEFINITION](fieldNode) {
        if (fieldNode.directives?.some(d => d.name.value === 'resolveTo')) {
          found = true;
          return false;
        }
        return undefined;
      },
    });
    if (found) {
      return true;
    }
  }
  return false;
}

export function hasResolveToDirectiveDefinition(
  additionalTypeDefs: readonly DocumentNode[] | undefined,
): boolean {
  if (!additionalTypeDefs?.length) {
    return false;
  }
  let found = false;
  for (const typeDefs of additionalTypeDefs) {
    visit(typeDefs, {
      [Kind.DIRECTIVE_DEFINITION](node) {
        if (node.name.value === 'resolveTo') {
          found = true;
          return false;
        }
        return undefined;
      },
    });
    if (found) {
      return true;
    }
  }
  return false;
}

/**
 * Pass `@resolveTo` directives through in `additionalTypeDefs` and inject the
 * `@resolveTo` directive definition when referenced but not yet defined, so
 * the stitch backbone can plan `@resolveTo` hops directly.
 */
export function ensureResolveToDirectiveDefinition(
  additionalTypeDefs: DocumentNode[] | undefined,
): DocumentNode[] {
  if (!additionalTypeDefs?.length) {
    return additionalTypeDefs ?? [];
  }
  if (
    hasResolveToDirective(additionalTypeDefs) &&
    !hasResolveToDirectiveDefinition(additionalTypeDefs)
  ) {
    return [parse(RESOLVE_TO_DIRECTIVE_DEFINITION), ...additionalTypeDefs];
  }
  return additionalTypeDefs;
}
