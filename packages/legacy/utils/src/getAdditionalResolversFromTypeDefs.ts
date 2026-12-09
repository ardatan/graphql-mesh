import type {
  ConstObjectValueNode,
  ConstValueNode,
  DocumentNode,
  FieldDefinitionNode,
} from 'graphql';
import { Kind, visit } from 'graphql';
import { normalizeResolveToArgs } from '@graphql-mesh/json-selection';
import type { YamlConfig } from '@graphql-mesh/types';
import type { resolveAdditionalResolvers } from './resolve-additional-resolvers.js';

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
        const resolveToArgumentMap: Record<string, unknown> = {};
        for (const resolveToArg of resolveToDef.arguments ?? []) {
          const resolveToArgName = resolveToArg.name.value;
          resolveToArgumentMap[resolveToArgName] = parseLiteral(resolveToArg.value);
        }
        const locationLabel = `field ${targetTypeName}.${fieldNode.name.value}`;
        const { config, errors } = normalizeResolveToArgs(resolveToArgumentMap, locationLabel);
        if (errors.length) {
          throw new Error(errors.join('\n'));
        }
        additionalResolversFromTypeDefs.push({
          targetTypeName,
          targetFieldName: fieldNode.name.value,
          ...(config ?? resolveToArgumentMap),
        } as any);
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
