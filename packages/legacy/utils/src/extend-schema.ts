import {
  extendSchema as graphqlExtendSchema,
  Kind,
  type DocumentNode,
  type GraphQLSchema,
} from 'graphql';

export type ExtendSchemaOptions = {
  assumeValid?: boolean;
  assumeValidSDL?: boolean;
};

/**
 * Drop type/directive definitions from `documentAST` that already exist on
 * `schema`. Needed when shared Mesh defs (e.g. `scalar JSONSelection` from
 * `@resolveTo`) are extended onto a schema that already stamped the same
 * companion from Connectors.
 */
export function omitDefinitionsAlreadyOnSchema(
  schema: GraphQLSchema,
  documentAST: DocumentNode,
): DocumentNode {
  const typeMap = schema.getTypeMap();
  const directiveNames = new Set(schema.getDirectives().map(d => d.name));
  const definitions = documentAST.definitions.filter(def => {
    switch (def.kind) {
      case Kind.SCALAR_TYPE_DEFINITION:
      case Kind.OBJECT_TYPE_DEFINITION:
      case Kind.INTERFACE_TYPE_DEFINITION:
      case Kind.UNION_TYPE_DEFINITION:
      case Kind.ENUM_TYPE_DEFINITION:
      case Kind.INPUT_OBJECT_TYPE_DEFINITION:
        return typeMap[def.name.value] == null;
      case Kind.DIRECTIVE_DEFINITION:
        return !directiveNames.has(def.name.value);
      default:
        return true;
    }
  });
  if (definitions.length === documentAST.definitions.length) {
    return documentAST;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions,
  };
}

/**
 * `graphql` v16 `extendSchema` drops `schema.extensions` (including Mesh/Connectors
 * `extensions.directives` used by `printSchemaWithDirectives`). v17 keeps them.
 * Always re-attach prior extensions so 16/17 stay equivalent.
 */
export function extendSchemaPreservingExtensions(
  schema: GraphQLSchema,
  documentAST: DocumentNode,
  options?: ExtendSchemaOptions,
): GraphQLSchema {
  const prior = schema.extensions;
  const filtered = omitDefinitionsAlreadyOnSchema(schema, documentAST);
  if (filtered.definitions.length === 0) {
    return schema;
  }
  const next = graphqlExtendSchema(schema, filtered, options);
  if (prior == null || Object.keys(prior).length === 0) {
    return next;
  }
  next.extensions = {
    ...prior,
    ...(next.extensions || {}),
  };
  return next;
}
