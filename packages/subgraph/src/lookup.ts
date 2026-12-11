import {
  getNamedType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { getDefDirectives } from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { getTypeResolveReference, setTypeResolveReference } from './resolve-reference.js';

export { getTypeResolveReference, setTypeResolveReference } from './resolve-reference.js';

function unwrapOutputType(type: GraphQLField<any, any>['type']) {
  let t: any = type;
  while (isNonNullType(t) || isListType(t)) {
    t = t.ofType;
  }
  return t;
}

function isListOutput(type: GraphQLField<any, any>['type']): boolean {
  let t: any = type;
  while (isNonNullType(t)) {
    t = t.ofType;
  }
  return isListType(t);
}

interface LookupFieldInfo {
  field: GraphQLField<any, any>;
  /** Map entity representation field name → Query field argument name */
  representationToArg: Map<string, string>;
}

/**
 * Collect Query fields marked `@lookup` (Federation Spec draft).
 * List-returning fields are skipped: use Mesh `@merge` for list/batch entries.
 */
function collectLookupFields(schema: GraphQLSchema): Map<string, LookupFieldInfo> {
  const queryType = schema.getQueryType();
  const byType = new Map<string, LookupFieldInfo>();
  if (!queryType) {
    return byType;
  }

  for (const field of Object.values(queryType.getFields())) {
    const directives = getDefDirectives(schema, field as any);
    const hasLookup = directives.some(d => d.name === 'lookup');
    if (!hasLookup) {
      continue;
    }
    if (isListOutput(field.type)) {
      // Federation Spec `@lookup` is single-object only.
      continue;
    }
    const returnType = getNamedType(unwrapOutputType(field.type));
    if (!isObjectType(returnType)) {
      continue;
    }

    const representationToArg = new Map<string, string>();
    for (const arg of field.args) {
      const argDirectives = getDefDirectives(schema, arg as any);
      const isDir = argDirectives.find(d => d.name === 'is');
      const entityField =
        typeof isDir?.args?.field === 'string' && isDir.args.field.length
          ? isDir.args.field
          : arg.name;
      representationToArg.set(entityField, arg.name);
    }

    // First `@lookup` per return type wins (same convention as connect entity: true).
    if (!byType.has(returnType.name)) {
      byType.set(returnType.name, { field, representationToArg });
    }
  }
  return byType;
}

/**
 * Pull the entity-type selection set from `_entities` field nodes (inline or
 * named fragments on the entity). Used so transport / wrapSchema resolvers see
 * a Query-field-shaped `info`, not the `_entities` field itself.
 */
function entitySelectionSetFromEntitiesInfo(
  info: GraphQLResolveInfo,
  typeName: string,
): SelectionSetNode | undefined {
  const fromSelections = (selections: readonly any[] | undefined): SelectionSetNode | undefined => {
    if (!selections) {
      return undefined;
    }
    for (const selection of selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const typeCondition = selection.typeCondition?.name.value;
        if (!typeCondition || typeCondition === typeName) {
          return selection.selectionSet;
        }
      }
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = info.fragments[selection.name.value];
        if (!fragment) {
          continue;
        }
        const typeCondition = fragment.typeCondition?.name.value;
        if (!typeCondition || typeCondition === typeName) {
          return fragment.selectionSet;
        }
      }
    }
    return undefined;
  };

  for (const fieldNode of info.fieldNodes) {
    const found = fromSelections(fieldNode.selectionSet?.selections);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * Build a ResolveInfo that looks like a call to the `@lookup` Query field so
 * wrapSchema / transport proxying resolvers delegate that field (and its entity
 * selection), not `Query._entities`.
 */
function lookupFieldResolveInfo(
  entitiesInfo: GraphQLResolveInfo,
  field: GraphQLField<any, any>,
  typeName: string,
): GraphQLResolveInfo {
  const queryType = entitiesInfo.schema.getQueryType();
  if (!queryType) {
    return entitiesInfo;
  }

  const selectionSet = entitySelectionSetFromEntitiesInfo(entitiesInfo, typeName);
  // Arguments come from the `args` object passed to the field resolver /
  // delegateToSchema; only the field name + entity selection matter on the AST.
  const fieldNode: FieldNode = {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: field.name },
    selectionSet,
  };

  return {
    ...entitiesInfo,
    fieldName: field.name,
    fieldNodes: [fieldNode],
    parentType: queryType,
    returnType: field.type,
    path: {
      prev: undefined,
      key: field.name,
      typename: queryType.name,
    },
  };
}

/**
 * Wire Federation Spec draft `@lookup` / `@is` into type-level
 * `resolveReference` callbacks used by `Query._entities`.
 *
 * `@internal` args/fields stay on the executable schema; callers that print
 * `_service { sdl }` should filter them (see {@link ensureFederationServiceField}).
 *
 * Does not remove or deprecate Mesh `@merge` list/batch entry fields.
 */
export function wireLookupEntityResolvers(schema: GraphQLSchema): GraphQLSchema {
  const lookupByType = collectLookupFields(schema);
  if (!lookupByType.size) {
    return schema;
  }

  for (const [typeName, info] of lookupByType) {
    const type = schema.getType(typeName);
    if (!type || !isObjectType(type)) {
      continue;
    }
    if (getTypeResolveReference(type)) {
      // Prefer an already-wired resolver (e.g. `@connect(entity: true)`).
      continue;
    }
    const { field, representationToArg } = info;
    setTypeResolveReference(type, (reference, context, infoArg) => {
      const args: Record<string, any> = {};
      for (const [entityField, argName] of representationToArg) {
        args[argName] = reference?.[entityField];
      }
      const resolveInfo = lookupFieldResolveInfo(infoArg, field, typeName);
      return field.resolve?.(null, args, context, resolveInfo);
    });
  }

  // Keep schema extensions markers for tests / tooling.
  const schemaDirectives = getDirectiveExtensions(schema) || {};
  (schema.extensions as any) = {
    ...(schema.extensions || {}),
    directives: schemaDirectives,
    meshLookupTypes: [...lookupByType.keys()],
  };

  return schema;
}
