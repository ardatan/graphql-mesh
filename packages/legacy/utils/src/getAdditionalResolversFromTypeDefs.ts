import type {
  ConstObjectValueNode,
  ConstValueNode,
  DocumentNode,
  FieldDefinitionNode,
} from 'graphql';
import { Kind, parse, visit } from 'graphql';
import type { YamlConfig } from '@graphql-mesh/types';
import type { resolveAdditionalResolvers } from './resolve-additional-resolvers.js';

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

function parseObject(ast: ConstObjectValueNode): any {
  const value = Object.create(null);
  ast.fields.forEach(field => {
    value[field.name.value] = parseLiteral(field.value);
  });

  return value;
}

function parseLiteral(ast: ConstValueNode): any {
  switch (ast.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN:
      return ast.value;
    case Kind.INT:
    case Kind.FLOAT:
      return parseFloat(ast.value);
    case Kind.OBJECT:
      return parseObject(ast);
    case Kind.LIST:
      return ast.values.map(n => parseLiteral(n));
    case Kind.NULL:
      return null;
  }
}

/**
 * @deprecated `@resolveTo` directives in `additionalTypeDefs` are passed
 * through to the stitch backbone directly rather than synthesized into classic
 * resolvers. Retained only for callers inspecting `@resolveTo` AST arguments.
 */
export function getAdditionalResolversFromTypeDefs(
  additionalTypeDefs: DocumentNode[],
): (
  | string
  | YamlConfig.AdditionalStitchingBatchResolverObject
  | YamlConfig.AdditionalStitchingResolverObject
  | YamlConfig.AdditionalSubscriptionObject
)[] {
  const additionalResolversFromTypeDefs: Parameters<typeof resolveAdditionalResolvers>[1] = [];
  function handleFieldNode(targetTypeName: string, fieldNode: FieldDefinitionNode) {
    if (fieldNode.directives?.length) {
      const resolveToDef = fieldNode.directives.find(d => d.name.value === 'resolveTo');
      if (resolveToDef != null) {
        const resolveToArgumentMap: any = {};
        for (const resolveToArg of resolveToDef.arguments) {
          const resolveToArgName = resolveToArg.name.value;
          resolveToArgumentMap[resolveToArgName] = parseLiteral(resolveToArg.value);
        }
        additionalResolversFromTypeDefs.push({
          targetTypeName,
          targetFieldName: fieldNode.name.value,
          ...resolveToArgumentMap,
        });
      }
    }
  }
  additionalTypeDefs?.forEach(typeDefs => {
    visit(typeDefs, {
      ObjectTypeDefinition(objectNode) {
        objectNode.fields?.forEach(fieldNode => handleFieldNode(objectNode.name.value, fieldNode));
      },
      ObjectTypeExtension(objectNode) {
        objectNode.fields?.forEach(fieldNode => handleFieldNode(objectNode.name.value, fieldNode));
      },
      InterfaceTypeDefinition(interfaceNode) {
        interfaceNode.fields?.forEach(fieldNode =>
          handleFieldNode(interfaceNode.name.value, fieldNode),
        );
      },
      InterfaceTypeExtension(interfaceNode) {
        interfaceNode.fields?.forEach(fieldNode =>
          handleFieldNode(interfaceNode.name.value, fieldNode),
        );
      },
    });
  });
  return additionalResolversFromTypeDefs;
}
