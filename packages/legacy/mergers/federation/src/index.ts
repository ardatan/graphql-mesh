import {
  buildSchema,
  getNamedType,
  GraphQLObjectType,
  GraphQLSchema,
  isInterfaceType,
  isLeafType,
  isObjectType,
  isTypeDefinitionNode,
  Kind,
  parse,
  visit,
  type DirectiveDefinitionNode,
  type GraphQLInterfaceType,
  type SelectionSetNode,
  type TypeDefinitionNode,
} from 'graphql';
import { type Logger } from '@graphql-hive/logger';
import { composeSubgraphs, type SubgraphConfig } from '@graphql-mesh/fusion-composition';
import { handleFederationSupergraph } from '@graphql-mesh/fusion-runtime';
import { createDefaultExecutor } from '@graphql-mesh/transport-common';
import type {
  MeshMerger,
  MeshMergerContext,
  MeshMergerOptions,
  RawSourceOutput,
} from '@graphql-mesh/types';
import {
  applySchemaTransforms,
  extendSchemaPreservingExtensions,
  hasResolveToDirective,
  omitIntrospectionTypes,
} from '@graphql-mesh/utils';
import { addResolversToSchema, mergeSchemas } from '@graphql-tools/schema';
import {
  asArray,
  getDirectiveExtensions,
  getDocumentNodeFromSchema,
  MapperKind,
  mapSchema,
  printSchemaWithDirectives,
  type Executor,
} from '@graphql-tools/utils';
import { wrapSchema } from '@graphql-tools/wrap';

type SubschemaConfig = Parameters<
  NonNullable<Parameters<typeof handleFederationSupergraph>[0]['onSubschemaConfig']>
>[0];

export type UnderthehoodOnSubgraphExecute = (
  subgraphName: string,
  executionRequest: Parameters<Executor>[0],
) => ReturnType<Executor>;

/**
 * Sole merger for legacy Mesh (`merger-stitching` and `merger-bare` packages were removed;
 * their config names and package names are accepted as aliases of `federation`).
 *
 * Sources -> subgraphs like Mesh v2 (`composeSubgraphs`), then:
 * - `getMesh` / `createMeshHTTPHandler`: `handleFederationSupergraph` with in-process
 *   source executors; HTTP serve runs Hive Gateway under the hood on the Supergraph SDL.
 * - Artifacts: emit Supergraph SDL for Hive Gateway (standard `@transport` resolution).
 *
 * Single-source passthrough (former bare) is kept for already-composed Supergraphs /
 * simple schemas that should not be re-composed as a subgraph.
 */
export default class FederationMerger implements MeshMerger {
  name = 'federation';
  supergraphSdl?: string;
  private log: Logger;
  constructor(options: MeshMergerOptions) {
    this.log = options.log;
    this.supergraphSdl =
      typeof options.supergraphSdl === 'string' && options.supergraphSdl.length > 0
        ? options.supergraphSdl
        : undefined;
  }

  getUnifiedSchema(context: MeshMergerContext) {
    const { rawSources, resolvers } = context;
    const typeDefs = context.typeDefs ?? [];
    if (rawSources.length === 0) {
      return this.handleLocalOnly({ typeDefs, resolvers });
    }

    if (rawSources.length === 1 && !shouldComposeSingleSource(rawSources[0], typeDefs, resolvers)) {
      return this.handleSingleSourcePassthrough({ ...context, typeDefs });
    }

    const sourceMap = new Map<RawSourceOutput, GraphQLSchema>();
    const executorByName = new Map<string, Executor>();
    let supergraphSdl = this.supergraphSdl;

    if (supergraphSdl) {
      this.log.debug(
        `Using pre-built under-the-hood supergraph artifact for ${rawSources.length} legacy source(s)`,
      );
      for (const rawSource of rawSources) {
        const schemaForSource = getSchemaForCompose(rawSource);
        sourceMap.set(rawSource, schemaForSource);
        executorByName.set(rawSource.name, getSourceExecutor(rawSource, schemaForSource));
      }
    } else {
      this.log.debug(
        `Composing a supergraph under the hood from ${rawSources.length} legacy source(s)`,
      );

      const subgraphs: SubgraphConfig[] = [];
      const schemasForCompose = stampRawMergeKeys(rawSources, rawSources.map(getSchemaForCompose));
      // Federation composition rejects one Subscription root field in two subgraphs, while the
      // former stitching merger let the last source defining it win. Keep that winner.
      const composeSchemas = omitShadowedSubscriptionFields(schemasForCompose);
      rawSources.forEach((rawSource, index) => {
        const schemaForCompose = schemasForCompose[index];
        sourceMap.set(rawSource, schemaForCompose);
        executorByName.set(rawSource.name, getSourceExecutor(rawSource, schemaForCompose));
        subgraphs.push({
          name: rawSource.name,
          schema: composeSchemas[index],
          // Prefer loader-stamped `@transport(location)` (compose also reads it).
          // Never invent mesh:// placeholders - Hive Gateway uses real transports.
          url: getTransportLocation(rawSource.schema) ?? getTransportLocation(schemaForCompose),
        });
      });

      const composed = composeSubgraphs(subgraphs);
      if (composed.errors?.length) {
        throw new AggregateError(
          composed.errors,
          `Failed to compose legacy Mesh sources into a supergraph; \n${composed.errors
            .map(e => `- ${e.message}`)
            .join('\n')}`,
        );
      }
      if (!composed.supergraphSdl) {
        throw new Error('Failed to compose legacy Mesh sources into a supergraph: empty SDL');
      }
      supergraphSdl = composed.supergraphSdl;
    }

    const onSubgraphExecute: UnderthehoodOnSubgraphExecute = (subgraphName, executionRequest) => {
      const executor = resolveSourceExecutor(executorByName, subgraphName);
      if (!executor) {
        throw new Error(
          `Legacy federation merger: no in-process executor for subgraph "${subgraphName}"`,
        );
      }
      return executor(executionRequest);
    };

    return this.buildExecutableFromSupergraphSdl({
      supergraphSdl,
      typeDefs,
      resolvers,
      sourceMap,
      onSubgraphExecute,
      subgraphCount: rawSources.length,
      restoreDirectivesFrom: rawSources.length === 1 ? rawSources[0].schema : undefined,
      rawMergeBySourceName: getRawMergeBySourceName(rawSources),
    });
  }

  /**
   * No sources: build the schema from local `additionalTypeDefs` / `additionalResolvers`
   * only, exactly like the former bare merger did.
   */
  private handleLocalOnly({
    typeDefs,
    resolvers,
  }: Pick<MeshMergerContext, 'typeDefs' | 'resolvers'>) {
    this.log.debug(`No sources, building the schema from local typeDefs and resolvers`);
    const schema = mergeSchemas({
      schemas: [],
      typeDefs,
      resolvers,
      assumeValid: true,
      assumeValidSDL: true,
    });
    schema.extensions = schema.extensions || {};
    Object.defineProperty(schema.extensions, 'sourceMap', {
      get: () => new Map<RawSourceOutput, GraphQLSchema>(),
    });
    return { schema };
  }

  private handleSingleSourcePassthrough({
    rawSources: [rawSource],
    typeDefs,
    resolvers,
  }: MeshMergerContext) {
    let schema = rawSource.schema;
    if (typeDefs.length > 0 || asArray(resolvers).length > 0) {
      for (const typeDef of typeDefs) {
        // graphql@16 extendSchema drops schema.extensions (Connectors @source/@link).
        schema = extendSchemaPreservingExtensions(schema, typeDef);
      }
      for (const resolversObj of asArray(resolvers)) {
        addResolversToSchema({
          schema,
          resolvers: resolversObj,
          updateResolversInPlace: true,
        });
      }
    }
    this.log.debug(`Single-source passthrough (federation merger)`);
    schema.extensions = schema.extensions || {};
    Object.defineProperty(schema.extensions, 'sourceMap', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: {
        get() {
          const nonExecutableSchema = mapSchema(schema);
          return applySchemaTransforms(
            nonExecutableSchema,
            rawSource,
            nonExecutableSchema,
            rawSource.transforms,
          );
        },
      },
    });
    // Already a Federation Supergraph (e.g. Supergraph handler): keep SDL for Gateway/artifacts.
    if (
      isLikelySupergraph(schema) &&
      !(schema.extensions as { supergraphSdl?: string }).supergraphSdl
    ) {
      (schema.extensions as { supergraphSdl?: string }).supergraphSdl =
        printSchemaWithDirectives(schema);
    }
    return {
      ...rawSource,
      schema,
    };
  }

  private buildExecutableFromSupergraphSdl(opts: {
    supergraphSdl: string;
    typeDefs: MeshMergerContext['typeDefs'];
    resolvers: MeshMergerContext['resolvers'];
    sourceMap: Map<RawSourceOutput, GraphQLSchema>;
    onSubgraphExecute: UnderthehoodOnSubgraphExecute;
    subgraphCount: number;
    restoreDirectivesFrom?: GraphQLSchema;
    rawMergeBySourceName?: Map<string, NonNullable<RawSourceOutput['merge']>>;
  }) {
    const unifiedGraph = buildSchema(opts.supergraphSdl, {
      assumeValid: true,
      assumeValidSDL: true,
    });

    // Function-valued settings (`argsFromKeys`, `key`, ...) cannot travel through the Supergraph
    // SDL; the handler's own lookup configuration wins for the types it names. The HTTP Gateway
    // rebuilds the graph from the SDL, so the same callback is handed off on the schema extensions.
    const applyRawMergeToSubschemaConfig = opts.rawMergeBySourceName?.size
      ? (subschemaConfig: SubschemaConfig) => {
          const rawMerge = subschemaConfig.name
            ? opts.rawMergeBySourceName?.get(subschemaConfig.name.toLowerCase())
            : undefined;
          if (rawMerge) {
            subschemaConfig.merge = { ...subschemaConfig.merge, ...rawMerge };
          }
        }
      : undefined;
    const { unifiedGraph: executableUnifiedGraph, executor: backboneExecutor } =
      handleFederationSupergraph({
        unifiedGraph,
        getUnifiedGraphSDL: () => opts.supergraphSdl,
        additionalTypeDefs: opts.typeDefs,
        additionalResolvers: opts.resolvers,
        onSubgraphExecute: opts.onSubgraphExecute,
        log: this.log,
        onSubschemaConfig: applyRawMergeToSubschemaConfig,
      });

    const stitchedConfig = executableUnifiedGraph.toConfig();
    let unifiedSchema = new GraphQLSchema({
      ...stitchedConfig,
      types: omitIntrospectionTypes(stitchedConfig.types),
      assumeValid: true,
    });
    if (opts.restoreDirectivesFrom) {
      unifiedSchema = restoreSourceDirectives(unifiedSchema, opts.restoreDirectivesFrom);
    }

    unifiedSchema.extensions = {
      ...executableUnifiedGraph.extensions,
      ...unifiedSchema.extensions,
      supergraphSdl: opts.supergraphSdl,
      onSubgraphExecute: opts.onSubgraphExecute,
      backboneExecutor,
      ...(applyRawMergeToSubschemaConfig
        ? { onSubschemaConfig: applyRawMergeToSubschemaConfig }
        : {}),
    };
    Object.defineProperty(unifiedSchema.extensions, 'sourceMap', {
      enumerable: true,
      get: () => opts.sourceMap,
    });

    this.log.debug(`Under-the-hood supergraph is ready (${opts.subgraphCount} subgraph(s))`);
    return {
      schema: unifiedSchema,
    };
  }
}

/**
 * A single source composed through the Supergraph keeps what a passthrough would have:
 * its non-Federation directive definitions (e.g. Connectors `@connect` / `@source` /
 * `@link`), the input and scalar types they reference, and the schema-level directive
 * usages carried in `extensions.directives`.
 */
function restoreSourceDirectives(unified: GraphQLSchema, source: GraphQLSchema): GraphQLSchema {
  const knownDirectives = new Set(unified.getDirectives().map(directive => directive.name));
  const sourceDocument = getDocumentNodeFromSchema(source);
  const directiveDefinitions = sourceDocument.definitions.filter(
    (definition): definition is DirectiveDefinitionNode =>
      definition.kind === Kind.DIRECTIVE_DEFINITION && !knownDirectives.has(definition.name.value),
  );

  let result = unified;
  if (directiveDefinitions.length > 0) {
    const sourceTypeDefinitions = new Map<string, TypeDefinitionNode>();
    for (const definition of sourceDocument.definitions) {
      if (isTypeDefinitionNode(definition)) {
        sourceTypeDefinitions.set(definition.name.value, definition);
      }
    }
    const missingTypeDefinitions = new Map<string, TypeDefinitionNode>();
    const collectNamedTypes = (node: DirectiveDefinitionNode | TypeDefinitionNode) => {
      visit(node, {
        NamedType(namedType) {
          const typeName = namedType.name.value;
          const typeDefinition = sourceTypeDefinitions.get(typeName);
          if (
            typeDefinition &&
            !unified.getType(typeName) &&
            !missingTypeDefinitions.has(typeName)
          ) {
            missingTypeDefinitions.set(typeName, typeDefinition);
            collectNamedTypes(typeDefinition);
          }
        },
      });
    };
    for (const directiveDefinition of directiveDefinitions) {
      collectNamedTypes(directiveDefinition);
    }
    result = extendSchemaPreservingExtensions(
      unified,
      {
        kind: Kind.DOCUMENT,
        definitions: [...missingTypeDefinitions.values(), ...directiveDefinitions],
      },
      { assumeValidSDL: true },
    );
  }

  const sourceDirectiveExtensions = (source.extensions as { directives?: unknown } | undefined)
    ?.directives;
  if (sourceDirectiveExtensions != null) {
    result.extensions = {
      ...result.extensions,
      directives: sourceDirectiveExtensions,
    };
  }
  return result;
}

function shouldComposeSingleSource(
  rawSource: RawSourceOutput,
  typeDefs: MeshMergerContext['typeDefs'],
  resolvers: MeshMergerContext['resolvers'],
): boolean {
  // Already a Supergraph document — do not re-compose as a subgraph.
  if (isLikelySupergraph(rawSource.schema)) {
    return false;
  }
  const hasAdditional = typeDefs.length > 0 || asArray(resolvers).length > 0;
  if (!hasAdditional) {
    return false;
  }
  // `@resolveTo` in additionalTypeDefs is planned first-class by the stitch backbone.
  if (hasResolveToDirective(typeDefs)) {
    return true;
  }
  // Former bare: compose when the source is wrapped/remote and extended.
  if (rawSource.executor || rawSource.transforms?.length) {
    return true;
  }
  // selectionSet additional resolvers need a federation execution plan.
  for (const resolversObj of asArray(resolvers)) {
    if (!resolversObj || typeof resolversObj !== 'object') continue;
    for (const typeName in resolversObj) {
      const fieldResolvers = (resolversObj as Record<string, unknown>)[typeName];
      if (!fieldResolvers || typeof fieldResolvers !== 'object') continue;
      for (const fieldName in fieldResolvers as object) {
        const fieldResolveObj = (fieldResolvers as Record<string, unknown>)[fieldName];
        if (
          fieldResolveObj &&
          typeof fieldResolveObj === 'object' &&
          (fieldResolveObj as { selectionSet?: unknown }).selectionSet != null
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isLikelySupergraph(schema: GraphQLSchema): boolean {
  return schema.getType('join__Graph') != null;
}

function getTransportLocation(schema: GraphQLSchema): string | undefined {
  const transport = getDirectiveExtensions(schema)?.transport?.[0] as
    { location?: string } | undefined;
  return typeof transport?.location === 'string' && transport.location.length > 0
    ? transport.location
    : undefined;
}

function preserveSchemaDirectiveExtensions(from: GraphQLSchema, to: GraphQLSchema): GraphQLSchema {
  const fromDirs = (from.extensions as { directives?: Record<string, unknown> } | undefined)
    ?.directives;
  if (!fromDirs || typeof fromDirs !== 'object') {
    return to;
  }
  const extensions: Record<string, any> = (to.extensions ||= {});
  const existing =
    extensions.directives && typeof extensions.directives === 'object'
      ? { ...extensions.directives }
      : {};
  for (const [key, value] of Object.entries(fromDirs)) {
    if (existing[key] == null) {
      existing[key] = value;
    }
  }
  extensions.directives = existing;
  return to;
}

type MergedTypeConfig = NonNullable<RawSourceOutput['merge']>[string];

function getRawMergeBySourceName(rawSources: RawSourceOutput[]) {
  const rawMergeBySourceName = new Map<string, NonNullable<RawSourceOutput['merge']>>();
  for (const rawSource of rawSources) {
    if (rawSource.merge && Object.keys(rawSource.merge).length > 0) {
      rawMergeBySourceName.set(rawSource.name.toLowerCase(), rawSource.merge);
    }
  }
  return rawMergeBySourceName;
}

/** `{ id }` / `id name` -> `id` (selection set to Federation `@key(fields:)`). */
function selectionSetToKeyFields(selectionSet: string): string | undefined {
  const trimmed = selectionSet.trim().replace(/^\{/, '').replace(/\}$/, '').trim();
  return trimmed || undefined;
}

/**
 * Whether the whole key selection, nested fields included, resolves on the source's own types:
 * Federation rejects a `@key` that names a field the subgraph does not define (KEY_INVALID_FIELDS).
 */
function keyResolvesOnType(keyFields: string, type: GraphQLObjectType): boolean {
  let keySelectionSet: SelectionSetNode;
  try {
    const [operation] = parse(`{ ${keyFields} }`).definitions;
    if (operation?.kind !== Kind.OPERATION_DEFINITION) {
      return false;
    }
    keySelectionSet = operation.selectionSet;
  } catch {
    return false;
  }
  const resolves = (
    parentType: GraphQLObjectType | GraphQLInterfaceType,
    selectionSet: SelectionSetNode,
  ): boolean =>
    selectionSet.selections.every(selection => {
      if (selection.kind !== Kind.FIELD) {
        return false;
      }
      const field = parentType.getFields()[selection.name.value];
      if (!field || field.args.length > 0) {
        return false;
      }
      const fieldType = getNamedType(field.type);
      if (!selection.selectionSet) {
        return isLeafType(fieldType);
      }
      return (
        (isObjectType(fieldType) || isInterfaceType(fieldType)) &&
        resolves(fieldType, selection.selectionSet)
      );
    });
  return resolves(type, keySelectionSet);
}

function getRawMergeKeyFields(typeMergeConfig: MergedTypeConfig): string[] {
  const selectionSets = [
    typeMergeConfig.selectionSet,
    ...(typeMergeConfig.entryPoints?.map(entryPoint => entryPoint.selectionSet) ?? []),
  ];
  const keyFields: string[] = [];
  for (const selectionSet of selectionSets) {
    const fields = selectionSet ? selectionSetToKeyFields(selectionSet) : undefined;
    if (fields && !keyFields.includes(fields)) {
      keyFields.push(fields);
    }
  }
  return keyFields;
}

/**
 * Handler-provided `rawSource.merge` (stitch `MergedTypeConfig`) carries no Federation keys.
 * Stamp `@key` from its selection sets on every source that defines the type and has the key
 * fields, so composition can connect the sources. Execution keeps the raw config (see
 * `applyRawMergeConfig`).
 */
function stampRawMergeKeys(
  rawSources: RawSourceOutput[],
  schemas: GraphQLSchema[],
): GraphQLSchema[] {
  const keysByType = new Map<string, string[]>();
  for (const rawSource of rawSources) {
    for (const [typeName, typeMergeConfig] of Object.entries(rawSource.merge ?? {})) {
      const keys = keysByType.get(typeName) ?? [];
      for (const keyFields of getRawMergeKeyFields(typeMergeConfig)) {
        if (!keys.includes(keyFields)) {
          keys.push(keyFields);
        }
      }
      keysByType.set(typeName, keys);
    }
  }
  if (keysByType.size === 0) {
    return schemas;
  }
  return schemas.map(schema => {
    const stamps: Array<[string, string[]]> = [];
    for (const [typeName, keys] of keysByType) {
      const type = schema.getType(typeName);
      if (!type || !isObjectType(type)) {
        continue;
      }
      const applicable = keys.filter(keyFields => keyResolvesOnType(keyFields, type));
      if (applicable.length > 0) {
        stamps.push([typeName, applicable]);
      }
    }
    if (stamps.length === 0) {
      return schema;
    }
    const stampMap = new Map(stamps);
    return mapSchema(schema, {
      [MapperKind.OBJECT_TYPE]: type => {
        const keys = stampMap.get(type.name);
        if (!keys) {
          return type;
        }
        const config = type.toConfig();
        const directives = { ...(getDirectiveExtensions(type) as Record<string, any>) };
        const existing: Array<{ fields: string }> = [].concat(directives.key ?? []);
        for (const fields of keys) {
          if (!existing.some(key => key?.fields === fields)) {
            existing.push({ fields });
          }
        }
        directives.key = existing;
        return new GraphQLObjectType({
          ...config,
          extensions: { ...config.extensions, directives },
        });
      },
    });
  });
}

function omitShadowedSubscriptionFields(schemas: GraphQLSchema[]): GraphQLSchema[] {
  const owners = new Map<string, number>();
  const getFieldNames = (schema: GraphQLSchema): string[] =>
    Object.keys((schema.getSubscriptionType()?.getFields() ?? {}) as Record<string, unknown>);
  schemas.forEach((schema, index) => {
    for (const fieldName of getFieldNames(schema)) {
      owners.set(fieldName, index);
    }
  });
  return schemas.map((schema, index) => {
    const fieldNames = getFieldNames(schema);
    const shadowed = new Set(fieldNames.filter(fieldName => owners.get(fieldName) !== index));
    if (shadowed.size === 0) {
      return schema;
    }
    if (shadowed.size === fieldNames.length) {
      return mapSchema(schema, { [MapperKind.SUBSCRIPTION]: () => null });
    }
    return mapSchema(schema, {
      [MapperKind.SUBSCRIPTION_ROOT_FIELD]: (fieldConfig, fieldName) =>
        shadowed.has(fieldName) ? null : fieldConfig,
    });
  });
}

function getSchemaForCompose(rawSource: RawSourceOutput): GraphQLSchema {
  if (!rawSource.transforms?.length && rawSource.executor == null) {
    return rawSource.schema;
  }
  if (!rawSource.transforms?.length) {
    return rawSource.schema;
  }
  const wrapped = wrapSchema({
    schema: rawSource.schema,
    executor: rawSource.executor ?? createDefaultExecutor(rawSource.schema),
    transforms: rawSource.transforms,
    batch: rawSource.batch,
  });
  return preserveSchemaDirectiveExtensions(rawSource.schema, wrapped);
}

function getSourceExecutor(rawSource: RawSourceOutput, schemaForCompose: GraphQLSchema): Executor {
  if (rawSource.transforms?.length) {
    return createDefaultExecutor(schemaForCompose);
  }
  if (rawSource.executor) {
    return rawSource.executor;
  }
  return createDefaultExecutor(rawSource.schema);
}

function resolveSourceExecutor(
  executorByName: Map<string, Executor>,
  subgraphName: string,
): Executor | undefined {
  const direct = executorByName.get(subgraphName);
  if (direct) {
    return direct;
  }
  const lower = subgraphName.toLowerCase();
  for (const [name, executor] of executorByName) {
    if (name.toLowerCase() === lower) {
      return executor;
    }
  }
  return undefined;
}
