import { isObjectType, type GraphQLField, type GraphQLSchema } from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';

type ResolveToArgs = {
  sourceName?: string;
  sourceTypeName?: string;
  sourceFieldName?: string;
  pubsubTopic?: string;
};

/**
 * Install local field resolvers for Mesh `@resolveTo` when serving a subgraph
 * via {@link buildSubgraphSchema}.
 *
 * Supergraph stitch plans `@resolveTo` nodes in the backbone. Subgraph-only
 * mode (Hive Gateway `subgraph:` / Yoga on Mesh SDL) has no planner: without
 * local resolvers, HTTP `wrapSchema` forwards the client selection (including
 * encapsulate namespace fields like `gql`) to upstream and fails validation.
 *
 * - `sourceFieldName: "__typename"` (encapsulate group root): return `{}` so
 *   nested fields can resolve locally (same shape as Connectors `$({})`).
 * - Same-schema field target: delegate to that field's resolver (encapsulate
 *   `_encapsulated_<name>_<field>` copies).
 * - `pubsubTopic` is left to {@link wirePubSubDirectives}.
 */
export function wireResolveToDirectives(schema: GraphQLSchema): GraphQLSchema {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith('__')) {
      continue;
    }
    for (const field of Object.values(type.getFields())) {
      const resolveTo = getResolveToArgs(field as GraphQLField<any, any>);
      if (!resolveTo || resolveTo.pubsubTopic) {
        continue;
      }
      const { sourceTypeName, sourceFieldName } = resolveTo;
      if (!sourceTypeName || !sourceFieldName) {
        continue;
      }
      if (sourceFieldName === '__typename') {
        // Encapsulate namespace root — virtual parent for nested meshSource / resolveTo.
        (field as GraphQLField<any, any>).resolve = () => ({});
        continue;
      }
      (field as GraphQLField<any, any>).resolve = (_root, args, context, info) => {
        const sourceType = info.schema.getType(sourceTypeName);
        if (!sourceType || !isObjectType(sourceType)) {
          return null;
        }
        const sourceField = sourceType.getFields()[sourceFieldName] as
          GraphQLField<any, any> | undefined;
        if (!sourceField?.resolve) {
          return null;
        }
        return sourceField.resolve(null, args, context, info);
      };
    }
  }
  return schema;
}

function getResolveToArgs(field: GraphQLField<any, any>): ResolveToArgs | undefined {
  const fromExtensions = getDirectiveExtensions(field)?.resolveTo;
  if (Array.isArray(fromExtensions) && fromExtensions.length) {
    return fromExtensions[0] as ResolveToArgs;
  }
  const fromAst = field.astNode?.directives?.find(d => d.name.value === 'resolveTo');
  if (!fromAst?.arguments?.length) {
    return undefined;
  }
  const args: ResolveToArgs = {};
  for (const arg of fromAst.arguments) {
    const value = arg.value;
    if (value.kind === 'StringValue') {
      (args as Record<string, string>)[arg.name.value] = value.value;
    }
  }
  return args;
}
