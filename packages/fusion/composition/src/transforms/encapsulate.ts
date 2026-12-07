import type { GraphQLFieldConfigMap, OperationTypeNode } from 'graphql';
import {
  DirectiveLocation,
  GraphQLDirective,
  GraphQLInputObjectType,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import {
  isFederationConnectorsSubgraph,
  type SubgraphConfig,
  type SubgraphTransform,
} from '../compose.js';
import { importFederationDirectives, importMeshDirectives } from '../federation-utils.js';
import { addInaccessibleDirective } from './filter-schema.js';

const OPERATION_TYPE_SUFFIX_MAP = {
  query: 'Query',
  mutation: 'Mutation',
  subscription: 'Subscription',
};

const DEFAULT_APPLY_TO = {
  query: true,
  mutation: true,
  subscription: true,
};

export interface EncapsulateTransformOpts {
  /**
   * Optional, name to use for grouping under the root types. If not specified, the API name is used.
   */
  name?: string;
  applyTo?: Record<OperationTypeNode, boolean>;
}

export function createEncapsulateTransform(opts: EncapsulateTransformOpts = {}): SubgraphTransform {
  return function encapsulateTransform(schema: GraphQLSchema, subgraphConfig: SubgraphConfig) {
    const groupName = opts.name || subgraphConfig.name;
    const isConnectors = isFederationConnectorsSubgraph(schema);
    const applyToMap: Record<OperationTypeNode, boolean> = {
      ...DEFAULT_APPLY_TO,
      ...(opts.applyTo || {}),
    };
    const newRootTypes: Record<string, GraphQLObjectType> = {};
    let inaccessibleDirectiveAdded = false;
    // Track whether any field actually receives `@resolveTo` (mixed Connector +
    // plain fields still need the def/import even when `isConnectors` is true).
    let emittedResolveTo = false;
    for (const opTypeString in applyToMap) {
      const operationType = opTypeString as OperationTypeNode;
      const originalType = schema.getRootType(operationType);
      if (originalType && applyToMap[operationType]) {
        const originalTypeConfig = originalType.toConfig();
        const wrappedTypeName = `${groupName}${OPERATION_TYPE_SUFFIX_MAP[operationType]}`;
        const originalFieldMapWithHidden: GraphQLFieldConfigMap<any, any> = {};
        const wrappedFieldMap: GraphQLFieldConfigMap<any, any> = {};
        for (const fieldName in originalTypeConfig.fields) {
          const originalFieldConfig = originalTypeConfig.fields[fieldName];
          // Already-hidden copies from a previous encapsulate stay on the root type.
          if (fieldName.startsWith('_encapsulated_')) {
            originalFieldMapWithHidden[fieldName] = originalFieldConfig;
            continue;
          }
          const originalDirectives = getDirectiveExtensions(originalFieldConfig) || {};
          // Nested encapsulate: keep existing namespace fields as-is under the new group
          // instead of re-pointing them at an SDK field that does not exist (#4962).
          if (originalDirectives.resolveTo?.[0]?.sourceFieldName === '__typename') {
            wrappedFieldMap[fieldName] = originalFieldConfig;
            if (originalDirectives.resolveTo?.length) {
              emittedResolveTo = true;
            }
            continue;
          }
          // Federation Connectors: move `@connect` onto the namespaced type field.
          // No `@resolveTo` / inaccessible root copies - namespace root is a virtual connector.
          if (isConnectors && originalDirectives.connect?.length) {
            wrappedFieldMap[fieldName] = {
              ...originalFieldConfig,
              extensions: {
                ...originalFieldConfig.extensions,
                directives: {
                  ...originalDirectives,
                },
              },
              astNode: undefined,
            };
            continue;
          }
          // Generate sourceArgs to forward all arguments
          const sourceArgs: Record<string, string> = {};
          if (originalFieldConfig.args) {
            for (const argName in originalFieldConfig.args) {
              sourceArgs[argName] = `{args.${argName}}`;
            }
          }
          const wrappedFieldName = `_encapsulated_${groupName}_${fieldName}`;
          emittedResolveTo = true;
          wrappedFieldMap[fieldName] = {
            ...originalFieldConfig,
            extensions: {
              ...originalFieldConfig.extensions,
              directives: {
                ...originalDirectives,
                resolveTo: [
                  {
                    sourceName: subgraphConfig.name,
                    sourceTypeName: originalType.name,
                    sourceFieldName: wrappedFieldName,
                    ...(Object.keys(sourceArgs).length > 0 && { sourceArgs }),
                  },
                ],
              },
            },
            astNode: undefined,
          };
          const newOriginalFieldConfig = {
            ...originalFieldConfig,
            extensions: {
              ...originalFieldConfig.extensions,
              directives: {
                ...originalDirectives,
              },
            },
            astNode: undefined,
          };
          addInaccessibleDirective(newOriginalFieldConfig);
          inaccessibleDirectiveAdded = true;
          originalFieldMapWithHidden[wrappedFieldName] = newOriginalFieldConfig;
        }
        const wrappedType = new GraphQLObjectType({
          name: wrappedTypeName,
          fields: wrappedFieldMap,
        });
        // Connectors: namespace root field is a virtual connector (`selection: "$({})"`).
        // Legacy Mesh path keeps `@resolveTo` → `__typename`.
        const groupFieldExtensions = isConnectors
          ? {
              directives: {
                connect: [
                  {
                    source: subgraphConfig.name,
                    selection: '$({})',
                  },
                ],
              },
            }
          : {
              directives: {
                resolveTo: [
                  {
                    sourceName: subgraphConfig.name,
                    sourceTypeName: originalType.name,
                    sourceFieldName: '__typename',
                  },
                ],
              },
            };
        if (!isConnectors) {
          emittedResolveTo = true;
        }
        newRootTypes[operationType] = new GraphQLObjectType({
          ...originalTypeConfig,
          fields: {
            ...originalFieldMapWithHidden,
            [groupName]: {
              type: new GraphQLNonNull(wrappedType),
              extensions: groupFieldExtensions,
            },
          },
        });
      } else {
        newRootTypes[operationType] = originalType;
      }
    }
    const schemaConfig = schema.toConfig();
    const newDirectives = [...schemaConfig.directives];
    // Gate def/import on whether `@resolveTo` was actually emitted (mixed schemas).
    const needsResolveTo = emittedResolveTo;
    if (needsResolveTo && !newDirectives.some(directive => directive.name === 'resolveTo')) {
      newDirectives.push(resolveToDirectiveForSchema(schema));
    }
    // `types: undefined` drops types that are not reachable as field return
    // types, including interface implementors (#8382). Keep only those extra
    // types so unused scalars (e.g. transport options) are not re-introduced.
    const reachableTypeMap = new GraphQLSchema({
      ...schemaConfig,
      types: undefined,
    }).getTypeMap();
    const typesToKeep = schemaConfig.types.filter(type => {
      if (
        type === schemaConfig.query ||
        type === schemaConfig.mutation ||
        type === schemaConfig.subscription ||
        type.name.startsWith('__')
      ) {
        return false;
      }
      if (reachableTypeMap[type.name]) {
        return false;
      }
      if (isObjectType(type) || isInterfaceType(type)) {
        return type.getInterfaces().length > 0;
      }
      return isUnionType(type);
    });
    const newSchema = new GraphQLSchema({
      ...schemaConfig,
      types: typesToKeep,
      directives: newDirectives,
      ...newRootTypes,
    });
    // Mesh core `@resolveTo` must be explicitly `@link`/`@composeDirective`-imported
    // (no auto-scan). Without this, composition drops the usages and encapsulate
    // nests cannot resolve at Gateway runtime. Skip on Connectors (no `@resolveTo`).
    let ready = needsResolveTo ? importMeshDirectives(newSchema, ['@resolveTo']) : newSchema;
    // Always import `@inaccessible` when encapsulate added it. Connectors subgraphs
    // may only have the Apollo connect `@link` at this point (no federation import yet).
    if (inaccessibleDirectiveAdded) {
      ready = importFederationDirectives(ready, ['@inaccessible']);
    }
    return ready;
  };
}

export const resolveToSourceArgsScalar = new GraphQLScalarType({
  name: 'ResolveToSourceArgs',
});

export const jsonSelectionScalar = new GraphQLScalarType({
  name: 'JSONSelection',
});

function scalarFromSchema(schema: GraphQLSchema, name: string, fallback: GraphQLScalarType) {
  const existing = schema.getType(name);
  if (existing != null && isScalarType(existing)) {
    return existing;
  }
  // Name already used by a non-scalar application type: use String for the
  // directive arg so we do not introduce a duplicate-named companion scalar.
  if (existing != null) {
    return GraphQLString;
  }
  return fallback;
}

export function resolveToDirectiveForSchema(schema: GraphQLSchema): GraphQLDirective {
  const resolveToSourceArgs = scalarFromSchema(
    schema,
    'ResolveToSourceArgs',
    resolveToSourceArgsScalar,
  );
  const jsonSelection = scalarFromSchema(schema, 'JSONSelection', jsonSelectionScalar);
  return new GraphQLDirective({
    name: 'resolveTo',
    locations: [DirectiveLocation.FIELD_DEFINITION],
    args: {
      additionalArgs: { type: resolveToSourceArgs },
      args: { type: resolveToSourceArgs },
      coordinate: { type: GraphQLString },
      filterBy: { type: GraphQLString },
      keyField: { type: GraphQLString },
      keysArg: { type: GraphQLString },
      pubsubTopic: { type: GraphQLString },
      requiredSelectionSet: { type: GraphQLString },
      result: { type: GraphQLString },
      resultSelection: { type: jsonSelection },
      resultType: { type: GraphQLString },
      sourceArgs: { type: resolveToSourceArgs },
      sourceFieldName: { type: GraphQLString },
      sourceName: { type: GraphQLString },
      sourceSelectionSet: { type: GraphQLString },
      sourceTypeName: { type: GraphQLString },
      subgraph: { type: GraphQLString },
      valueKeyField: { type: GraphQLString },
    },
  });
}

/** Default directive definition when no schema context is available. */
export const resolveToDirective = resolveToDirectiveForSchema(
  new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: { _: { type: GraphQLString } },
    }),
  }),
);
