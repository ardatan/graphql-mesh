import {
  concatAST,
  extendSchema,
  getNamedType,
  GraphQLSchema,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
  isSpecifiedDirective,
  isUnionType,
  Kind,
  responsePathAsArray,
  specifiedDirectives,
  type DocumentNode,
  type GraphQLDirective,
  type GraphQLFieldResolver,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLTypeResolver,
} from 'graphql';
import {
  canReadByFieldName as canReadByFieldNameImport,
  canReadParentFieldName as canReadParentFieldNameImport,
  defaultMergedResolver as classicDefaultMergedResolverImport,
  getReceiver as getReceiverImport,
  getStoredResponseKey as getStoredResponseKeyImport,
  getSubschema as getSubschemaImport,
  getUnpathedErrors as getUnpathedErrorsImport,
  isDelegatedOperation as isDelegatedOperationImport,
  isExternalObject as isExternalObjectImport,
  isSubschemaConfig,
  resolveExternalValue as resolveExternalValueImport,
  Subschema,
  type StitchingInfo,
  type SubschemaConfig,
} from '@graphql-tools/delegate';
import { applyExtensions, mergeExtensions, mergeResolvers } from '@graphql-tools/merge';
import {
  addResolversToSchema,
  assertResolversPresent,
  extendResolversFromInterfaces,
} from '@graphql-tools/schema';
import { inspect, relocatedError, type IResolvers } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { BackboneStatus, getBackboneStatus } from './backbone/backboneStatus.js';
import { defaultMergedResolver as backboneDefaultMergedResolver } from './backbone/defaultMergedResolver.js';
import {
  CLIENT_OWNED_TYPENAME_VALUE as CLIENT_OWNED_TYPENAME_VALUE_IMPORT,
  readStoredRuntimeTypename as readStoredRuntimeTypenameImport,
} from './backbone/execute/runtimeTypename.js';
import { isPlanResolvedField } from './backbone/planResolvedFields.js';
import { installRootProxyingResolvers } from './backbone/rootProxyingResolvers.js';
import { getStitchingInfo } from './getStitchingInfo.js';
import { resolveLocalFieldResult } from './resolveLocalFieldResult.js';
import { addStitchingInfo, completeStitchingInfo, createStitchingInfo } from './stitchingInfo.js';
import {
  deferComputedFieldsTransformer,
  splitMergedTypeEntryPointsTransformer,
} from './subschemaConfigTransforms/index.js';
import { buildTypeCandidates, buildTypes } from './typeCandidates.js';
import {
  type IStitchSchemasOptions,
  type MergeTypeCandidate,
  type SubschemaConfigTransform,
} from './types.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const canReadParentFieldName = canReadParentFieldNameImport;
const classicDefaultMergedResolver = classicDefaultMergedResolverImport;
const canReadByFieldName = canReadByFieldNameImport;
const canReadParentFieldName = canReadParentFieldNameImport;
const getReceiver = getReceiverImport;
const getStoredResponseKey = getStoredResponseKeyImport;
const isDelegatedOperation = isDelegatedOperationImport;
const getSubschema = getSubschemaImport;
const getUnpathedErrors = getUnpathedErrorsImport;
const isExternalObject = isExternalObjectImport;
const resolveExternalValue = resolveExternalValueImport;

export function stitchSchemas<TContext extends Record<string, any> = Record<string, any>>(
  options: IStitchSchemasOptions<TContext>,
): GraphQLSchema {
  const {
    resolvers = {},
    inheritResolversFromInterfaces = false,
    resolverValidationOptions = {},
    updateResolversInPlace = true,
    schemaExtensions,
    onStitchedSchema,
    ...rest
  } = options;
  let {
    typeCandidates,
    newTypeMap,
    newDirectives,
    rootTypeNameMap,
    stitchingInfo,
    schemaDefs,
    extensions,
    mergeDirectives,
  } = prepareStitchingData(options);

  let schema: GraphQLSchema;
  {
    // try to optimize memory...
    // allocate inside scope to allow freeing after.
    const finalTypes = Object.values(newTypeMap);

    if (!mergeDirectives) {
      stripCustomDirectiveUsages(finalTypes);
    }

    schema = new GraphQLSchema({
      query: newTypeMap[rootTypeNameMap.query] as GraphQLObjectType,
      mutation: newTypeMap[rootTypeNameMap.mutation] as GraphQLObjectType,
      subscription: newTypeMap[rootTypeNameMap.subscription] as GraphQLObjectType,
      types: finalTypes,
      directives: newDirectives,
      astNode: schemaDefs.schemaDef,
      extensionASTNodes: schemaDefs.schemaExtensions,
      extensions: null,
      assumeValid: rest.assumeValid,
    });
  }

  if (extensions.length > 0) {
    const mergedExtensions = concatAST(extensions);
    schema = extendSchema(schema, mergedExtensions);
  }

  // addLocalFieldResolvers writes the wrappers it builds back into this map, so
  // clone it two levels first and leave the caller's resolver objects untouched.
  // A resolver map reused across stitchSchemas calls (a gateway's additional
  // resolvers on every schema reload) would otherwise gain one wrapper per call,
  // each closing over that call's stitchingInfo and keeping the whole superseded
  // schema alive.
  const resolverMap: IResolvers = cloneResolverMap(mergeResolvers(resolvers), schema);

  const finalResolvers = inheritResolversFromInterfaces
    ? extendResolversFromInterfaces(schema, resolverMap)
    : resolverMap;

  stitchingInfo = completeStitchingInfo(stitchingInfo, finalResolvers, schema);

  // Slim stitch defaultMergedResolver: plan owns entity nodes.
  const gatewayDefaultFieldResolver = backboneDefaultMergedResolver;

  addLocalFieldResolvers(
    schema,
    finalResolvers,
    stitchingInfo,
    typeCandidates,
    extensions,
    gatewayDefaultFieldResolver,
  );

  schema = addResolversToSchema({
    schema,
    defaultFieldResolver: gatewayDefaultFieldResolver,
    resolvers: finalResolvers,
    resolverValidationOptions,
    inheritResolversFromInterfaces: false,
    updateResolversInPlace,
  });

  wrapMergedTypeResolversForBackboneHydration(schema, stitchingInfo);

  const resolverValidationOptionsEntries = Object.entries(resolverValidationOptions);

  if (
    resolverValidationOptionsEntries.length > 0 &&
    resolverValidationOptionsEntries.some(([, o]) => o !== 'ignore')
  ) {
    assertResolversPresent(schema, resolverValidationOptions);
  }

  applyProgressiveOverrideOpts(stitchingInfo, options);
  addStitchingInfo(schema, stitchingInfo);

  if (schemaExtensions) {
    const mergedSchemaExtensions = Array.isArray(schemaExtensions)
      ? mergeExtensions(schemaExtensions)
      : schemaExtensions;

    applyExtensions(schema, mergedSchemaExtensions);
  }

  // Optional pre-attach transform. Stitch stays generic — federation owns
  // filterInternalFieldsAndTypes and wires it via this hook. Replacements must
  // keep extensions.stitchingInfo (restore from the pre-hook schema when omitted).
  let subscribeBeforeHook: Map<string, unknown> | undefined;
  if (onStitchedSchema) {
    const before = schema;
    subscribeBeforeHook = collectSubscribeFunctions(schema);
    const next = onStitchedSchema(schema) || schema;
    if (next !== before) {
      const beforeInfo = getStitchingInfo(before);
      const nextInfo = getStitchingInfo(next);
      if (beforeInfo != null && nextInfo == null) {
        const extensions = { ...next.extensions, stitchingInfo: beforeInfo };
        schema = new GraphQLSchema({ ...next.toConfig(), extensions });
      } else {
        schema = next;
      }
    }
  }

  // A `subscribe` the hook installed is a user override just like one from the
  // resolver map: keep that field on the classic path. Functions stitching
  // generated for subschema fields were captured before the hook and don't count.
  if (subscribeBeforeHook != null) {
    const userSubscribeFields = getStitchingInfo(schema)?.userSubscribeFields;
    if (userSubscribeFields != null) {
      const finalSubscribe = collectSubscribeFunctions(schema);
      // A resolver-map `subscribe` the hook removed no longer overrides anything.
      const subscriptionTypeName = schema.getSubscriptionType()?.name;
      for (const key of [...userSubscribeFields]) {
        if (subscriptionTypeName != null && key.startsWith(`${subscriptionTypeName}.`)) {
          if (!finalSubscribe.has(key)) {
            userSubscribeFields.delete(key);
          }
        }
      }
      for (const [key, subscribe] of finalSubscribe) {
        if (subscribeBeforeHook.get(key) !== subscribe) {
          userSubscribeFields.add(key);
        }
      }
    }
  }

  // Re-apply after onStitchedSchema so a replacement stitchingInfo still gets
  // progressive-override metadata from stitch opts (federation no longer writes
  // these via schemaExtensions / post-hook mutation).
  applyProgressiveOverrideOpts(getStitchingInfo(schema), options);
  // After onStitchedSchema: a replacement schema still needs resolveType to
  // prefer RUNTIME_TYPENAME when the enumerable `__typename` key is client-owned.
  wrapAbstractTypeResolversForClientOwnedTypename(schema);

  // Shared executor + root proxies (plan/locals from info.schema).
  return installRootProxyingResolvers(schema);
}

/** `Subscription.field` -> the field's `subscribe` function, for every subscription root field. */
function collectSubscribeFunctions(schema: GraphQLSchema): Map<string, unknown> {
  const result = new Map<string, unknown>();
  const subscriptionType = schema.getSubscriptionType();
  if (subscriptionType == null) {
    return result;
  }
  for (const [fieldName, field] of Object.entries(subscriptionType.getFields())) {
    if (typeof field.subscribe === 'function') {
      result.set(`${subscriptionType.name}.${fieldName}`, field.subscribe);
    }
  }
  return result;
}

/** Copy progressive-override opts onto stitchingInfo (reusable collections only). */
function applyProgressiveOverrideOpts(
  stitchingInfo: StitchingInfo<any> | undefined,
  options: Pick<
    IStitchSchemasOptions<any>,
    'overrideLabels' | 'handleProgressiveOverride' | 'contextProviders'
  >,
): void {
  if (stitchingInfo == null) {
    return;
  }
  if (options.contextProviders != null) {
    stitchingInfo.contextProviders = options.contextProviders;
  }
  if (options.overrideLabels != null) {
    stitchingInfo.overrideLabels =
      options.overrideLabels instanceof Set ? options.overrideLabels : [...options.overrideLabels];
  }
  if (options.handleProgressiveOverride != null) {
    stitchingInfo.handleProgressiveOverride = options.handleProgressiveOverride;
  }
}

function stripCustomDirectiveUsages(types: GraphQLNamedType[]): void {
  const isBuiltin = (d: { name: { value: string } }) =>
    isSpecifiedDirective(
      // @ts-expect-error it's ok to use just the name, isSpecifiedDirective does the same internally
      { name: d.name.value },
    );

  for (const type of types) {
    if (type.astNode?.directives?.length) {
      type.astNode = {
        ...type.astNode,
        directives: type.astNode.directives.filter(isBuiltin),
      };
    }
    if (isObjectType(type) || isInterfaceType(type)) {
      for (const field of Object.values(type.getFields())) {
        if (field.astNode?.directives?.length) {
          field.astNode = {
            ...field.astNode,
            directives: field.astNode.directives.filter(isBuiltin),
          };
        }
      }
    } else if (isInputObjectType(type)) {
      for (const field of Object.values(type.getFields())) {
        if (field.astNode?.directives?.length) {
          field.astNode = {
            ...field.astNode,
            directives: field.astNode.directives.filter(isBuiltin),
          };
        }
      }
    } else if (isEnumType(type)) {
      for (const value of type.getValues()) {
        if (value.astNode?.directives?.length) {
          value.astNode = {
            ...value.astNode,
            directives: value.astNode.directives.filter(isBuiltin),
          };
        }
      }
    }
  }
}

function isResolverRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Copies the resolver map one level, and the field configs of object and
 * interface types one level more, so addLocalFieldResolvers can write its
 * wrappers into the copy. Every other entry (enum value maps, scalar
 * instances or configs, union and input type resolvers, functions) is passed
 * through by reference: it is never mutated, and enum internal values in
 * particular must keep their identity.
 */
function cloneResolverMap(resolverMap: IResolvers, schema: GraphQLSchema): IResolvers {
  const cloned: IResolvers = {};
  for (const typeName in resolverMap) {
    const typeResolvers = resolverMap[typeName];
    if (typeResolvers === undefined) {
      continue;
    }
    const type = schema.getType(typeName);
    if (!isResolverRecord(typeResolvers) || (!isObjectType(type) && !isInterfaceType(type))) {
      cloned[typeName] = typeResolvers;
      continue;
    }
    const fieldConfigs: Record<string, unknown> = typeResolvers;
    const clonedType: Record<string, unknown> = {};
    for (const fieldName in fieldConfigs) {
      const field = fieldConfigs[fieldName];
      clonedType[fieldName] = isResolverRecord(field) ? { ...field } : field;
    }
    cloned[typeName] = clonedType as IResolvers[string];
  }
  return cloned;
}

/**
 * Lets fields that are not provided by any subschema (introduced through the
 * `typeDefs` or `resolvers` options) return plain objects containing only the
 * key fields of a merged type; those get delegated to the owning subschema so
 * the rest of the fields resolve through regular type merging.
 */
/**
 * Prefer planner/runtime typename stamps when GraphQL.js completes an interface
 * or union. Client-owned `__typename: id` occupies the enumerable key, so the
 * default resolver must not treat that id as the abstract runtime type.
 */
function wrapAbstractTypeResolversForClientOwnedTypename(schema: GraphQLSchema): void {
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__')) {
      continue;
    }
    if (!isInterfaceType(type) && !isUnionType(type)) {
      continue;
    }
    const previous = type.resolveType;
    // Types with no schema resolveType must stay unset. GraphQL uses
    // `resolveType ?? typeResolver`, so installing a wrapper here would mask
    // the execution-level resolver for unstamped values.
    if (typeof previous !== 'function') {
      continue;
    }
    const wrapped: GraphQLTypeResolver<any, any> = (value, context, info, abstractType) => {
      if (value != null && typeof value === 'object' && !Array.isArray(value)) {
        // Only the stored runtime stamp outranks a configured resolver.
        // An ordinary enumerable `__typename` stays an input to that resolver.
        const stamped = readStoredRuntimeTypenameImport(value as Record<string, unknown>);
        if (typeof stamped === 'string') {
          const concrete = schema.getType(stamped);
          if (isObjectType(concrete) && schema.isSubType(abstractType, concrete)) {
            return stamped;
          }
        }
      }
      return previous(value, context, info, abstractType);
    };
    try {
      type.resolveType = wrapped;
    } catch {
      Object.defineProperty(type, 'resolveType', {
        value: wrapped,
        writable: true,
        configurable: true,
      });
    }
  }
}

/**
 * Wrap merged-entity field resolvers: ExternalObject parents resolve from
 * response keys (and rethrow matching unpathed errors); otherwise call the
 * previous resolver (backbone DMR preferred over classic).
 */
function wrapMergedTypeResolversForBackboneHydration<TContext extends Record<string, any>>(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo<TContext>,
): void {
  for (const typeName of Object.keys(stitchingInfo.mergedTypes)) {
    const type = schema.getType(typeName);
    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }
    const locals = stitchingInfo.localFields?.get(typeName);
    for (const [fieldName, field] of Object.entries(type.getFields())) {
      if (locals?.has(fieldName)) {
        continue;
      }
      const previous = field.resolve;
      if (previous == null) {
        continue;
      }
      // Prefer backbone DMR over classic `@graphql-tools/delegate` DMR (same
      // function name). Classic ignores aliases on non-ExternalObject parents;
      // `projectDataToOperation` also drops ExternalObject stamps, so alias
      // keys must still resolve after projection.
      const resolvePrevious =
        previous === backboneDefaultMergedResolver || previous.name !== 'defaultMergedResolver'
          ? previous
          : backboneDefaultMergedResolver;
      field.resolve = function defaultMergedResolver(
        parent: any,
        args: any,
        context: any,
        info: any,
      ) {
        // ExternalObject parents are backbone/stitch payloads. Handle them even
        // when callers omit contextValue (HYDRATED lives on a private bag then).
        // Backbone-planned queries/mutations: skip type merging (already hydrated).
        // Classic execute paths (subscription, @defer/@stream) still need
        // mergeFields for nested entity stubs (Comment.post → Post.title,
        // deferred author.name, etc.).
        if (parent != null && isExternalObject(parent)) {
          const responseKey = getStoredResponseKey(info);
          const skipTypeMerging = !isDelegatedOperation(info);
          // Nested @stream under SubschemaConfig.defer: initial payload may
          // only include initialCount items. Classic DMR yields the rest from the
          // IncrementalReceiver, so it must run even when the key is already
          // present with a partial list.
          if (
            getReceiver(parent) &&
            info?.fieldNodes?.some((fn: { directives?: readonly { name: { value: string } }[] }) =>
              fn.directives?.some(d => d.name.value === 'stream'),
            )
          ) {
            return classicDefaultMergedResolver(parent, args, context, info);
          }
          // visitResult / MapLeafValues can materialize deferred keys as
          // own-properties set to `undefined` before patches arrive — treat
          // those as missing so classic DMR can refetch / wait on the receiver.
          const hasUsableKey = (key: string) =>
            Object.prototype.hasOwnProperty.call(parent, key) && parent[key] !== undefined;
          if (
            responseKey === '__typename' &&
            responseKey !== info.fieldName &&
            CLIENT_OWNED_TYPENAME_VALUE_IMPORT in parent
          ) {
            return parent[CLIENT_OWNED_TYPENAME_VALUE_IMPORT];
          }
          if (hasUsableKey(responseKey)) {
            return resolveExternalValue(
              parent[responseKey],
              getUnpathedErrors(parent),
              getSubschema(parent, responseKey),
              context,
              info,
              undefined,
              skipTypeMerging,
            );
          }
          if (
            hasUsableKey(info.fieldName) &&
            canReadByFieldName(info, responseKey) &&
            canReadParentFieldName(parent, info)
          ) {
            return resolveExternalValue(
              parent[info.fieldName],
              getUnpathedErrors(parent),
              getSubschema(parent, info.fieldName),
              context,
              info,
              undefined,
              skipTypeMerging,
            );
          }
          // Classic @defer/@stream: gateway-owned deferred selections are
          // omitted from the initial subgraph response, so the key is missing.
          // Classic DMR runs mergeFields / resolveMissingFieldFromSourceSubschema.
          // A subscription root stays on the previous resolver. A nested
          // subscription field whose stored key is missing is resolved the
          // same way, so a deferred alias is not read from the key property.
          if (!skipTypeMerging && info?.operation?.operation !== 'subscription') {
            return classicDefaultMergedResolver(parent, args, context, info);
          }
          // Missing key: rethrow unpathed subgraph errors (shared-root non-null).
          // Otherwise fall through so subscription / local resolvers still run.
          const unpathed = getUnpathedErrors(parent);
          // Subscriptions match the stored path below. resolveExternalValue would
          // treat a subgraph root name as this field when the names differ.
          if (info?.operation?.operation !== 'subscription') {
            const reported = resolveExternalValue(
              null,
              unpathed,
              getSubschema(parent, responseKey),
              context,
              info,
            );
            if (reported != null) {
              return reported;
            }
          }
          const clientPath = info.path ? responsePathAsArray(info.path) : [];
          const match = unpathed.find(error => {
            const path = error.path;
            if (!path?.length) {
              return true;
            }
            // Compare the whole client path. The last name alone would treat
            // an error on touched.label as an error on touched.related.label.
            // Delegation drops a subscription root alias, so the stored path
            // can still start with the subgraph field name.
            const located = pathOnClientResponse(path, clientPath);
            return (
              located.length === clientPath.length &&
              located.every((segment, index) => segment === clientPath[index])
            );
          });
          if (match) {
            throw match.path?.length && clientPath.length
              ? relocatedError(match, pathOnClientResponse(match.path, clientPath))
              : match;
          }
          // A nested subscription field whose stored key is missing is resolved
          // like a deferred field, after a matching error has been kept.
          if (
            !skipTypeMerging &&
            info?.operation?.operation === 'subscription' &&
            info.path?.prev != null &&
            !hasUsableKey(responseKey)
          ) {
            return classicDefaultMergedResolver(parent, args, context, info);
          }
          // Subscriptions still run previous resolvers first. A deferred field of
          // another subschema is absent from the event, so load it afterwards.
          if (!skipTypeMerging && info?.operation?.operation === 'subscription') {
            return handleMaybePromise(
              () => resolvePrevious(parent, args, context, info),
              result =>
                result !== undefined
                  ? result
                  : classicDefaultMergedResolver(parent, args, context, info),
            );
          }
        }
        return resolvePrevious(parent, args, context, info);
      };
    }
  }
}

/**
 * Map a stored subgraph error path onto the client path.
 * Stitching drops the alias of a delegated subscription root, so the stored
 * path starts with the subgraph field name. Nested aliases stay on the request,
 * so the rest of the path already matches when the error belongs to this field.
 */
function pathOnClientResponse(
  path: ReadonlyArray<string | number>,
  clientPath: ReadonlyArray<string | number>,
): ReadonlyArray<string | number> {
  if (path.length !== clientPath.length || path.length === 0 || path[0] === clientPath[0]) {
    return path;
  }
  for (let index = 1; index < path.length; index++) {
    if (path[index] !== clientPath[index]) {
      return path;
    }
  }
  return [clientPath[0]!, ...path.slice(1)];
}

function addLocalFieldResolvers<TContext extends Record<string, any>>(
  schema: GraphQLSchema,
  resolvers: IResolvers,
  stitchingInfo: StitchingInfo<TContext>,
  typeCandidates: Record<string, Array<MergeTypeCandidate<TContext>>>,
  extensions: readonly DocumentNode[],
  gatewayDefaultFieldResolver: GraphQLFieldResolver<any, any>,
): void {
  const subschemaFields = new Set<string>();
  const localFields = new Map<string, Set<string>>();
  const userSubscribeFields = new Set<string>();
  for (const typeName in typeCandidates) {
    for (const candidate of typeCandidates[typeName]!) {
      if (!isObjectType(candidate.type) && !isInterfaceType(candidate.type)) {
        continue;
      }
      const fieldNames = Object.keys(candidate.type.getFields()) as string[];
      if (candidate.transformedSubschema != null || candidate.subschema != null) {
        for (const fieldName of fieldNames) {
          subschemaFields.add(`${typeName}.${fieldName}`);
        }
      } else {
        let fields = localFields.get(typeName);
        if (fields == null) {
          fields = new Set();
          localFields.set(typeName, fields);
        }
        for (const fieldName of fieldNames) {
          fields.add(String(fieldName));
        }
      }
    }
  }
  for (const extDoc of extensions) {
    for (const def of extDoc.definitions) {
      if (
        (def.kind === Kind.OBJECT_TYPE_EXTENSION || def.kind === Kind.INTERFACE_TYPE_EXTENSION) &&
        def.fields?.length
      ) {
        const typeName = def.name.value;
        for (const fieldDef of def.fields) {
          const fieldName = fieldDef.name.value;
          const isResolveTo = fieldDef.directives?.some(d => d.name.value === 'resolveTo') === true;
          if (!isResolveTo && subschemaFields.has(`${typeName}.${fieldName}`)) {
            continue;
          }
          let fields = localFields.get(typeName);
          if (fields == null) {
            fields = new Set();
            localFields.set(typeName, fields);
          }
          fields.add(fieldName);
        }
      }
    }
  }
  for (const typeName in resolvers) {
    const typeResolvers = resolvers[typeName];
    if (typeResolvers == null || typeof typeResolvers !== 'object') {
      continue;
    }
    let fields = localFields.get(typeName);
    if (fields == null) {
      fields = new Set();
      localFields.set(typeName, fields);
    }
    for (const fieldName in typeResolvers) {
      if (fieldName.startsWith('__')) {
        continue;
      }
      fields.add(String(fieldName));
      const fieldResolver = (typeResolvers as Record<string, any>)[fieldName];
      if (typeof fieldResolver?.subscribe === 'function') {
        userSubscribeFields.add(`${typeName}.${fieldName}`);
      }
    }
  }
  // Persist for the backbone planner (Island nodes).
  stitchingInfo.localFields = localFields;
  stitchingInfo.userSubscribeFields = userSubscribeFields;

  for (const [typeName, fieldNames] of localFields) {
    const type = schema.getType(typeName);
    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }
    const fields = type.getFields();
    for (const fieldName of fieldNames) {
      const field = fields[fieldName];
      const existing = (resolvers[typeName] as Record<string, any> | undefined)?.[fieldName];
      if (
        field == null ||
        // subschema-owned fields keep their proxying resolver unless the user overrode it
        (existing == null && subschemaFields.has(`${typeName}.${fieldName}`))
      ) {
        continue;
      }
      const namedType = getNamedType(field.type);
      const originalResolve = typeof existing === 'function' ? existing : existing?.resolve;
      // Property-only locals use schema defaultFieldResolver (includes
      // resolveLocalFieldResult). Only wrap real user resolvers.
      if (originalResolve == null) {
        continue;
      }
      const returnsMergedType = stitchingInfo.mergedTypes[namedType.name] != null;
      const namedTypeResolvers = resolvers[namedType.name];
      const providedFields =
        returnsMergedType && namedTypeResolvers != null && typeof namedTypeResolvers === 'object'
          ? new Set(
              Object.keys(namedTypeResolvers).filter(fieldName => !fieldName.startsWith('__')),
            )
          : undefined;
      // After Island hydration, graphql-js re-walks and would re-invoke user
      // resolvers without selectionSet deps - short-circuit via the gateway
      // default. Wrap leaf locals too (User.name + selectionSet: '{ age }'),
      // not only fields that return merged types.
      // Otherwise run the user resolve then hydrate merged returns.
      const wrappedResolve = (parent: any, args: any, context: any, info: any) => {
        if (
          parent != null &&
          typeof parent === 'object' &&
          info != null &&
          getBackboneStatus(context) !== BackboneStatus.EXECUTING
        ) {
          const responseKey = isExternalObject(parent)
            ? getStoredResponseKey(info)
            : typeof info.path?.key === 'string'
              ? info.path.key
              : typeof info.fieldName === 'string'
                ? info.fieldName
                : undefined;
          // Own property alone is not proof (classic subscriptions still run
          // explicit leaf resolvers). Short-circuit when backbone already
          // resolved the key: ExternalObject payloads, or Island-stamped
          // plan-resolved fields on projected plain parents (avoids
          // User:User:Ada double-prefix). Classic subscription parents never
          // receive plan-resolved stamps.
          if (
            responseKey != null &&
            Object.prototype.hasOwnProperty.call(parent, responseKey) &&
            (isPlanResolvedField(parent, responseKey) ||
              (isExternalObject(parent) && parent[responseKey] != null))
          ) {
            return gatewayDefaultFieldResolver(parent, args, context, info);
          }
        }
        return handleMaybePromise(
          () => originalResolve(parent, args, context, info),
          result =>
            returnsMergedType
              ? resolveLocalFieldResult(result, context, info, stitchingInfo, providedFields)
              : result,
        );
      };
      if (existing != null && typeof existing === 'object') {
        existing.resolve = wrappedResolve;
      } else {
        ((resolvers[typeName] ||= {}) as Record<string, any>)[fieldName] = wrappedResolve;
      }
    }
  }
}

// Clone-less computed deferral + entrypoint split (isolation clones removed).
const computedFieldPresets: Array<SubschemaConfigTransform<any>> = [
  deferComputedFieldsTransformer,
  splitMergedTypeEntryPointsTransformer,
];

function applySubschemaConfigTransforms<TContext = Record<string, any>>(
  subschemaConfigTransforms: Array<SubschemaConfigTransform<TContext>>,
  subschemaOrSubschemaConfig: GraphQLSchema | SubschemaConfig<any, any, any, TContext>,
  subschemaMap: Map<
    GraphQLSchema | SubschemaConfig<any, any, any, TContext>,
    Subschema<any, any, any, TContext>
  >,
  originalSubschemaMap: Map<
    Subschema<any, any, any, TContext>,
    GraphQLSchema | SubschemaConfig<any, any, any, TContext>
  >,
): Array<Subschema<any, any, any, TContext>> {
  let subschemaConfig: SubschemaConfig<any, any, any, TContext>;
  if (isSubschemaConfig(subschemaOrSubschemaConfig)) {
    subschemaConfig = subschemaOrSubschemaConfig;
  } else if (subschemaOrSubschemaConfig instanceof GraphQLSchema) {
    subschemaConfig = { schema: subschemaOrSubschemaConfig };
  } else {
    throw new TypeError('Received invalid input.' + inspect(subschemaOrSubschemaConfig));
  }

  const transformedSubschemaConfigs = subschemaConfigTransforms
    .concat(computedFieldPresets)
    .reduce(
      (transformedSubschemaConfigs, subschemaConfigTransform) =>
        transformedSubschemaConfigs.flatMap(ssConfig => subschemaConfigTransform(ssConfig)),
      [subschemaConfig],
    );

  const transformedSubschemas = transformedSubschemaConfigs.map(
    ssConfig => new Subschema<any, any, any, TContext>(ssConfig),
  );

  const baseSubschema = transformedSubschemas[0];

  subschemaMap.set(subschemaOrSubschemaConfig, baseSubschema!);

  for (const subschema of transformedSubschemas) {
    originalSubschemaMap.set(subschema, subschemaOrSubschemaConfig);
  }

  return transformedSubschemas;
}

function prepareStitchingData<TContext extends Record<string, any>>(
  options: IStitchSchemasOptions<TContext>,
) {
  const {
    subschemas = [],
    types = [],
    typeDefs = [],
    onTypeConflict,
    mergeTypes = true,
    typeMergingOptions,
    subschemaConfigTransforms = [],
    ...rest
  } = options;

  const mergeDirectives = rest.mergeDirectives ?? true;
  const transformedSubschemas: Array<Subschema<any, any, any, TContext>> = [];

  // These maps take up a lot of memory during large stitches...
  const subschemaMap = new Map();
  const originalSubschemaMap = new Map();

  for (const subschema of subschemas) {
    for (const transformedSubschemaConfig of applySubschemaConfigTransforms(
      subschemaConfigTransforms,
      subschema,
      subschemaMap,
      originalSubschemaMap,
    )) {
      transformedSubschemas.push(transformedSubschemaConfig);
    }
  }

  const directiveMap: Record<string, GraphQLDirective> = Object.create(null);
  for (const directive of specifiedDirectives) {
    directiveMap[directive.name] = directive;
  }
  const schemaDefs = Object.create(null);

  // note that typeCandidates is usually a massive object in large schemas
  const [typeCandidates, rootTypeNameMap, extensions] = buildTypeCandidates({
    subschemas: transformedSubschemas,
    originalSubschemaMap,
    types,
    typeDefs: typeDefs || [],
    parseOptions: rest,
    directiveMap,
    schemaDefs,
    mergeDirectives,
  });

  const stitchingInfo = createStitchingInfo(subschemaMap, typeCandidates, mergeTypes);

  const { typeMap: newTypeMap, directives: newDirectives } = buildTypes({
    typeCandidates,
    directives: Object.values(directiveMap),
    stitchingInfo,
    rootTypeNames: Object.values(rootTypeNameMap),
    onTypeConflict,
    mergeTypes,
    typeMergingOptions,
  });

  // We only return the specific references the main function actually needs.
  // Everything else falls out of scope and gets Garbage Collected.
  // This is critical to optimize memory usage since schemas can be very big.
  return {
    typeCandidates,
    newTypeMap,
    newDirectives,
    rootTypeNameMap,
    stitchingInfo,
    schemaDefs,
    extensions,
    mergeDirectives,
  };
}
