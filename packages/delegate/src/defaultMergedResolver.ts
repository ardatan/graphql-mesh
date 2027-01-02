import {
  defaultFieldResolver,
  getNamedType,
  getNullableType,
  GraphQLError,
  GraphQLSchema,
  isAbstractType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  responsePathAsArray,
  type FieldNode,
  type GraphQLResolveInfo,
  type SelectionSetNode,
} from 'graphql';
import { isAsyncIterable } from '@graphql-tools/utils';
import { createDeferredPromise, handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import { canReadParentFieldName } from './canReadParentFieldName.js';
import {
  canReadByFieldName as canReadByFieldNameImport,
  getDelegatedClientKeys as getDelegatedClientKeysImport,
  getStoredResponseKey as getStoredResponseKeyImport,
  storedKeyOf as storedKeyOfImport,
} from './clientKeys/delegatedClientKeys.js';
import { getCoercedVariableValues } from './getCoercedVariableValues.js';
import { handleOverrideByDelegation } from './handleOverrideByDelegation.js';
import {
  getReceiver as getReceiverImport,
  type IncrementalReceiver,
} from './IncrementalReceiver.js';
import { getPlanLeftOverFromParent, type DelegationPlanLeftOver } from './leftOver.js';
import {
  annotateExternalObject as annotateExternalObjectImport,
  EMPTY_OBJECT,
  getActualFieldNodes as getActualFieldNodesImport,
  getSubschema as getSubschemaImport,
  getUnpathedErrors as getUnpathedErrorsImport,
  handleResolverResult as handleResolverResultImport,
  isExternalObject as isExternalObjectImport,
  mergeFields as mergeFieldsImport,
  withMergedObjectPath as withMergedObjectPathImport,
} from './mergeFields.js';
import { resolveExternalValue as resolveExternalValueImport } from './resolveExternalValue.js';
import {
  getHoistedFieldTarget,
  getHoistedSourceType,
  getHoistFieldMeta,
  resolveSourceFieldName,
} from './resolveSourceFieldName.js';
import { type Subschema } from './Subschema.js';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from './symbols.js';
import {
  type ExternalObject,
  type MergedTypeInfo,
  type MergedTypeResolver,
  type StitchingInfo,
  type SubschemaConfig,
} from './types.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const canReadByFieldName = canReadByFieldNameImport;
const getDelegatedClientKeys = getDelegatedClientKeysImport;
const getStoredResponseKey = getStoredResponseKeyImport;
const storedKeyOf = storedKeyOfImport;
const getReceiver = getReceiverImport;
const annotateExternalObject = annotateExternalObjectImport;
const getActualFieldNodes = getActualFieldNodesImport;
const getSubschema = getSubschemaImport;
const getUnpathedErrors = getUnpathedErrorsImport;
const handleResolverResult = handleResolverResultImport;
const isExternalObject = isExternalObjectImport;
const mergeFields = mergeFieldsImport;
const withMergedObjectPath = withMergedObjectPathImport;
const resolveExternalValue = resolveExternalValueImport;

const FIELD_SUBSCHEMA_MAP_SYMBOL: typeof FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT =
  FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL: typeof OBJECT_SUBSCHEMA_SYMBOL_IMPORT =
  OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL: typeof UNPATHED_ERRORS_SYMBOL_IMPORT = UNPATHED_ERRORS_SYMBOL_IMPORT;
const hasOwn = Object.prototype.hasOwnProperty;

/**
 * Pick which inner subschema should satisfy a missing deferred field.
 *
 * Prefer `uniqueFields` (single owner). For fields present on multiple
 * subschemas (`nonUniqueFields`), honour merge `override` the same way the
 * delegation planner does, otherwise fall back to the first candidate
 * (planner default before scoring).
 */
function pickInnerFieldOwner(
  mergedTypeInfo: MergedTypeInfo,
  fieldName: string,
  info: GraphQLResolveInfo,
  context: Record<string, any>,
): Subschema | undefined {
  const uniqueOwner = mergedTypeInfo.uniqueFields[fieldName];
  if (uniqueOwner != null) {
    return uniqueOwner;
  }
  const candidates = mergedTypeInfo.nonUniqueFields[fieldName];
  if (candidates == null || candidates.length === 0) {
    return undefined;
  }
  for (const candidate of candidates) {
    const overrideHandler =
      candidate.merge?.[mergedTypeInfo.typeName]?.fields?.[fieldName]?.override;
    // handleOverrideByDelegation is memoized with WeakMap keys; skip when
    // context is missing (same guard as the delegation planner).
    if (
      overrideHandler != null &&
      context != null &&
      handleOverrideByDelegation(info, context, overrideHandler)
    ) {
      return candidate;
    }
  }
  return candidates[0];
}

/**
 * True when the parent does not yet have a usable value for `responseKey`.
 * `undefined` own-properties (e.g. from visitResult materializing deferred
 * selections before they arrive) are treated as missing.
 */
function isMissingFieldValue(parent: Record<string, any>, responseKey: string): boolean {
  return (
    !Object.prototype.hasOwnProperty.call(parent, responseKey) || parent[responseKey] === undefined
  );
}

/** Streamed items come back as the subgraph left them. Convert each one before the gateway completes it. */
async function* convertStreamedItems(
  items: AsyncIterable<any>,
  parent: ExternalObject,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  responseKey: string,
): AsyncGenerator<any> {
  const listType = getNullableType(info.returnType);
  const itemType = isListType(listType) ? listType.ofType : info.returnType;
  const unpathedErrors = getUnpathedErrors(parent);
  const subschema = getSubschema(parent, responseKey);
  for await (const item of items) {
    yield resolveExternalValue(item, unpathedErrors, subschema, context, info, itemType);
  }
}

function fieldHasStreamDirective(info: GraphQLResolveInfo): boolean {
  for (const fieldNode of info.fieldNodes) {
    const directives = fieldNode.directives;
    if (directives == null) {
      continue;
    }
    for (let i = 0; i < directives.length; i++) {
      if (directives[i]!.name.value === 'stream') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolver that knows how to:
 * a) handle aliases for proxied schemas
 * b) handle errors from proxied schemas
 * c) handle external to internal enum conversion
 * d) fall back to the field name for plain resolver data merged into
 *    external objects, which is keyed by literal field name
 */
export function defaultMergedResolver(
  parent: ExternalObject,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
) {
  if (!parent) {
    return null;
  }

  // check to see if parent is not a proxied result, i.e. if parent resolver was manually overwritten
  // See https://github.com/ardatan/graphql-tools/issues/967
  if (!isExternalObject(parent)) {
    return defaultFieldResolver(parent, args, context, info);
  }

  const responseKey = getStoredResponseKey(info);

  // If the parent is satisfied for the left over after a nested delegation, try to resolve it
  const receiver = getReceiver(parent);
  // A `@stream` list can be present with only its first items.
  if (receiver && (fieldHasStreamDirective(info) || isMissingFieldValue(parent, responseKey))) {
    return resolveForwardedField(receiver, parent, args, context, info, responseKey);
  }
  if (isMissingFieldValue(parent, responseKey)) {
    return resolveMissingField(parent, args, context, info, responseKey);
  }
  return handleResult(parent, responseKey, context, info);
}

/**
 * The parent comes from a request with a forwarded `@defer` or `@stream`, so
 * the field can still arrive in a later payload. Stitching resolves a field that was
 * not part of that request, or that no payload delivered.
 */
function resolveForwardedField(
  receiver: IncrementalReceiver,
  parent: ExternalObject,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  responseKey: string,
) {
  if (isMissingFieldValue(parent, responseKey) && !canArriveInPayload(parent, context, info)) {
    return resolveMissingField(parent, args, context, info, responseKey);
  }
  // Use object identity so batch-delegate splits of nested lists still resolve
  // deferred keys on the correct parent object.
  return handleMaybePromise(
    () =>
      fieldHasStreamDirective(info)
        ? receiver.requestList(parent, responseKey, info)
        : receiver.requestField(parent, responseKey),
    value => {
      if (value === undefined && !receiver.aborted) {
        return resolveMissingField(parent, args, context, info, responseKey);
      }
      if (isAsyncIterable(value)) {
        return convertStreamedItems(value, parent, context, info, responseKey);
      }
      return resolveExternalValue(
        value,
        getUnpathedErrors(parent),
        getSubschema(parent, responseKey),
        context,
        info,
      );
    },
  );
}

/**
 * False when the request that returned `parent` cannot have contained the
 * field. True when that is not known, because then only the payloads can tell.
 */
function canArriveInPayload(
  parent: ExternalObject,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
): boolean {
  const subschema = parent[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined;
  const typeName = info.parentType.name;
  const type = subschema?.transformedSchema?.getType(typeName);
  if (!isObjectType(type) || info.fieldName === '__typename') {
    return true;
  }
  if (type.getFields()[info.fieldName] == null) {
    return false;
  }
  const fieldConfig = subschema?.merge?.[typeName]?.fields?.[info.fieldName];
  // Stitching requests these from the same subschema again, together with their inputs.
  if (fieldConfig?.computed || fieldConfig?.contextArguments?.length) {
    return false;
  }
  return (
    fieldConfig?.override == null ||
    context == null ||
    handleOverrideByDelegation(info, context, fieldConfig.override)
  );
}

function resolveMissingField(
  parent: ExternalObject,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  responseKey: string,
) {
  const leftOver = getPlanLeftOverFromParent(parent);
  if (leftOver && isLeftOverField(leftOver, responseKey)) {
    return waitForLeftOverField(parent, responseKey, context, info, leftOver);
  }
  // plain resolver data merged into an external object is keyed by the
  // literal field name; when the request aliases the field, resolve it the
  // way graphql-js default resolution would on a plain object
  if (
    canReadByFieldName(info, responseKey) &&
    canReadParentFieldName(parent, info) &&
    !isMissingFieldValue(parent, info.fieldName)
  ) {
    return defaultFieldResolver(parent, args, context, info);
  }
  const stitchingInfo = info.schema?.extensions?.stitchingInfo as StitchingInfo;
  const parentTypeName = parent.__typename || info.parentType?.name;
  const mergedTypeInfo = parentTypeName ? stitchingInfo?.mergedTypes[parentTypeName] : undefined;
  const sourceSubschema = parent[OBJECT_SUBSCHEMA_SYMBOL] as Subschema;
  if (mergedTypeInfo && sourceSubschema) {
    const fieldNode: FieldNode = {
      kind: Kind.FIELD,
      name: info.fieldNodes[0]?.name ?? {
        kind: Kind.NAME,
        value: info.fieldName,
      },
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: info.fieldNodes,
      },
    };
    return handleMaybePromise(
      () =>
        mergeFields(
          mergedTypeInfo,
          parent,
          sourceSubschema,
          context,
          info,
          [fieldNode],
          undefined,
          true,
        ),
      () => {
        if (!isMissingFieldValue(parent, responseKey)) {
          return handleResult(parent, responseKey, context, info);
        }
        // mergeFields may have staged @requires deps and left this field in
        // plan leftover. Wait on a deferred instead of returning undefined,
        // otherwise multi-stage requires never settle (e.g.
        // requires-with-fragments from the owning subgraph).
        const leftOverAfter = getPlanLeftOverFromParent(parent);
        if (leftOverAfter && isLeftOverField(leftOverAfter, responseKey)) {
          return waitForLeftOverField(parent, responseKey, context, info, leftOverAfter);
        }
        // Deferred selections are omitted from the initial subgraph request.
        // mergeFields only plans fields that live on *other* subschemas, so a
        // field that belongs on the source subschema but was skipped under
        // @defer must be re-fetched from that source (or resolved locally).
        return resolveMissingFieldFromSourceSubschema(
          parent,
          args,
          context,
          info,
          sourceSubschema,
          mergedTypeInfo,
        );
      },
    );
  }
  if (sourceSubschema) {
    return resolveMissingFieldFromSourceSubschema(parent, args, context, info, sourceSubschema);
  }
  return undefined;
}

/**
 * A parent keeps the leftover of its latest delegation plan, and a deferred
 * field gets a plan of its own. A leftover can only deliver the fields that its
 * own plan could not place, so any other missing field needs a new plan.
 */
function isLeftOverField(leftOver: DelegationPlanLeftOver, responseKey: string): boolean {
  // Compare by response key: the planner may have copied the field nodes.
  return leftOver.unproxiableFieldNodes.some(
    fieldNode => (fieldNode.alias?.value ?? fieldNode.name.value) === responseKey,
  );
}

/** Queue a missing field on the leftover, and return a promise for its value. */
function waitForLeftOverField(
  parent: ExternalObject,
  responseKey: string,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  leftOver: DelegationPlanLeftOver,
): Promise<unknown> {
  let missingDeferredFields = leftOver.missingFieldsParentDeferredMap.get(parent);
  if (!missingDeferredFields) {
    missingDeferredFields = new Map();
    leftOver.missingFieldsParentDeferredMap.set(parent, missingDeferredFields);
  }
  const existingDeferred = missingDeferredFields.get(responseKey);
  if (existingDeferred) {
    return existingDeferred.promise;
  }
  let missingFieldNodes = leftOver.missingFieldsParentMap.get(parent);
  if (!missingFieldNodes) {
    missingFieldNodes = [];
    leftOver.missingFieldsParentMap.set(parent, missingFieldNodes);
  }
  missingFieldNodes.push(...info.fieldNodes);
  const deferred = createDeferredPromise<unknown>();
  missingDeferredFields.set(responseKey, deferred);
  leftOverDeferredContext.set(deferred, {
    parentTypeName: parent.__typename || info.parentType.name,
    fieldName: info.fieldName,
    responseKey,
    path: responsePathAsArray(info.path),
    sourceSubschema: parent[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined,
  });
  handleLeftOver(parent, context, info, leftOver);
  return deferred.promise;
}

/**
 * Take the queued fields that `subschema` should resolve. They leave the queue
 * before the request starts, because the result can lead back here before the
 * request is settled, and a field that is still queued would be requested again.
 */
function takeMissingFieldNodes(
  leftOver: DelegationPlanLeftOver,
  parent: ExternalObject,
  subschema: Subschema,
  mergedTypeInfo: MergedTypeInfo,
): FieldNode[] {
  const taken: FieldNode[] = [];
  const remaining: FieldNode[] = [];
  for (const fieldNode of leftOver.missingFieldsParentMap.get(parent) ?? []) {
    const fieldName = fieldNode.name.value;
    const uniqueOwner = mergedTypeInfo.uniqueFields[fieldName];
    const owners = uniqueOwner ? [uniqueOwner] : mergedTypeInfo.nonUniqueFields[fieldName];
    (!owners || owners.includes(subschema) ? taken : remaining).push(fieldNode);
  }
  if (remaining.length) {
    leftOver.missingFieldsParentMap.set(parent, remaining);
  } else {
    leftOver.missingFieldsParentMap.delete(parent);
  }
  return taken;
}

/**
 * Resolve a field that was skipped in the initial delegation (typically because
 * it lived under `@defer`).
 *
 * Prefer the merged-type resolver for the source subschema when one exists so
 * HTTP / remote subschemas can be re-queried by key. Otherwise fall back to a
 * local field resolver on an executable source schema.
 */
function resolveMissingFieldFromSourceSubschema(
  parent: ExternalObject,
  args: Record<string, any>,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  subschema: GraphQLSchema | SubschemaConfig | Subschema,
  mergedTypeInfo?: MergedTypeInfo,
) {
  const responseKey = getStoredResponseKey(info);
  const typedSubschema = subschema as Subschema;
  const parentTypeName = parent.__typename || info.parentType.name;

  // Prefer transformedSchema for merge planning (field presence), but always
  // resolve local fields from the original executable schema - transformed
  // schemas may already point at defaultMergedResolver and would recurse.
  const originalSchema: GraphQLSchema | undefined =
    (subschema as SubschemaConfig).schema ??
    (subschema instanceof GraphQLSchema ? subschema : undefined);
  const planningSchema = typedSubschema.transformedSchema ?? originalSchema ?? undefined;
  const typeInSubschema = planningSchema?.getType(parentTypeName);
  const fieldInSubschema =
    isObjectType(typeInSubschema) && typeInSubschema.getFields()[info.fieldName] != null;

  // Only re-query the source subschema when the missing field actually exists
  // there (deferred exclusion). Fields that live on other subschemas are owned
  // by mergeFields above - do not invent a source refetch for them.
  const mergedTypeResolver = fieldInSubschema && mergedTypeInfo?.resolvers?.get(typedSubschema);

  if (mergedTypeResolver && isObjectType(typeInSubschema)) {
    const selectionSet: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: info.fieldNodes,
    };

    return handleMaybePromise(
      () =>
        mergedTypeResolver(
          parent,
          context,
          withMergedObjectPath(info, true),
          typedSubschema,
          selectionSet,
          undefined,
          typeInSubschema,
        ),
      resolverResult => {
        handleResolverResult(
          resolverResult,
          typedSubschema,
          selectionSet,
          parent,
          parent[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null),
          info,
          responsePathAsArray(info.path).slice(0, -1),
          parent[UNPATHED_ERRORS_SYMBOL] ?? [],
        );
        if (!isMissingFieldValue(parent, responseKey)) {
          return handleResult(parent, responseKey, context, info);
        }
        return undefined;
      },
    );
  }

  if (originalSchema == null) {
    return undefined;
  }

  // HoistField: resolve the nested source field on the path the transform wraps.
  const hoist = getHoistFieldMeta(subschema, parentTypeName, info.fieldName);
  if (hoist) {
    const target = getHoistedFieldTarget(parent, hoist);
    const sourceType = getHoistedSourceType(
      originalSchema,
      // Prefer the original type name when RenameTypes is also present.
      resolveOriginalTypeName(originalSchema, parentTypeName, hoist.typeName),
      hoist,
    );
    if (target && isObjectType(sourceType)) {
      // Value may already be present from a forwarded nested patch.
      if (!isMissingFieldValue(target.parent, target.fieldName)) {
        const value = applyLeafOutputTransforms(subschema, info, target.parent[target.fieldName]);
        parent[responseKey] = value;
        return resolveExternalValue(
          value,
          getUnpathedErrors(parent),
          subschema as any,
          context,
          info,
        );
      }
      const nestedField = sourceType.getFields()[target.fieldName];
      const nestedResolve = nestedField?.resolve;
      if (nestedResolve != null && nestedResolve !== defaultFieldResolver) {
        return handleMaybePromise(
          () => nestedResolve(target.parent, args, context, info),
          value => {
            const mapped = applyLeafOutputTransforms(subschema, info, value);
            parent[responseKey] = mapped;
            if (parent[FIELD_SUBSCHEMA_MAP_SYMBOL]) {
              parent[FIELD_SUBSCHEMA_MAP_SYMBOL][responseKey] = subschema as any;
            }
            return resolveExternalValue(
              mapped,
              getUnpathedErrors(parent),
              subschema as any,
              context,
              info,
            );
          },
        );
      }
    }
  }

  const sourceFieldName = resolveSourceFieldName(subschema, parentTypeName, info.fieldName);

  // After transforms like RenameTypes, parent.__typename / info.parentType may
  // use the gateway name while the executable source schema still uses the
  // original name. Fall back to a unique field-owner match when needed.
  let originalType = originalSchema.getType(parentTypeName);
  if (!isObjectType(originalType)) {
    const candidates = Object.values(originalSchema.getTypeMap()).filter(
      t => isObjectType(t) && !t.name.startsWith('__') && t.getFields()[sourceFieldName] != null,
    );
    originalType = candidates.length === 1 ? candidates[0] : undefined;
  }
  if (!isObjectType(originalType)) {
    return undefined;
  }

  const field = originalType.getFields()[sourceFieldName];
  const resolve = field?.resolve;
  if (resolve == null || resolve === defaultFieldResolver) {
    // Skip the schema-default field resolver: it only reads parent[fieldName],
    // which is exactly what we already know is missing.
    return undefined;
  }

  // When the executable source is itself a stitched/wrapped schema, its field
  // resolver is defaultMergedResolver again. Calling it with the same parent
  // recurses. Re-fetch via the nested schema's merged-type resolver for the
  // field owner when available.
  //
  // Match by identity *or* name: wrapped stitch schemas may install another
  // resolver also named `defaultMergedResolver` (different function instance),
  // e.g. wrapSchema-over-stitch + @defer without SubschemaConfig.defer.
  if (resolve === defaultMergedResolver || resolve.name === 'defaultMergedResolver') {
    const innerStitchingInfo = originalSchema.extensions?.stitchingInfo as
      StitchingInfo | undefined;
    const innerTypeName =
      (typeof parent.__typename === 'string' && parent.__typename) || parentTypeName;
    const innerMergedTypeInfo = innerStitchingInfo?.mergedTypes[innerTypeName];
    const fieldOwner =
      innerMergedTypeInfo &&
      pickInnerFieldOwner(innerMergedTypeInfo, sourceFieldName, info, context);
    const ownerResolver = fieldOwner && innerMergedTypeInfo?.resolvers.get(fieldOwner);
    const typeInOwner =
      fieldOwner &&
      (fieldOwner.transformedSchema.getType(innerTypeName) ??
        originalSchema.getType(innerTypeName));
    if (ownerResolver && fieldOwner && typeInOwner && isObjectType(typeInOwner)) {
      const selectionSet: SelectionSetNode = {
        kind: Kind.SELECTION_SET,
        selections: info.fieldNodes,
      };
      // Annotate a working copy so handleResolverResult can merge into it
      // without mutating outer wrap symbols incorrectly.
      const innerParent: ExternalObject = annotateExternalObject(
        { ...parent },
        getUnpathedErrors(parent),
        fieldOwner,
        Object.create(null),
      );
      const innerInfo = withMergedObjectPath({ ...info, schema: originalSchema }, true);
      return handleMaybePromise(
        () =>
          ownerResolver(
            innerParent,
            context,
            innerInfo,
            fieldOwner,
            selectionSet,
            undefined,
            typeInOwner,
          ),
        resolverResult => {
          handleResolverResult(
            resolverResult,
            fieldOwner,
            selectionSet,
            innerParent,
            innerParent[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null),
            innerInfo,
            responsePathAsArray(info.path).slice(0, -1),
            innerParent[UNPATHED_ERRORS_SYMBOL] ?? [],
          );
          if (!isMissingFieldValue(innerParent, responseKey)) {
            const value = innerParent[responseKey];
            parent[responseKey] = value;
            if (parent[FIELD_SUBSCHEMA_MAP_SYMBOL]) {
              parent[FIELD_SUBSCHEMA_MAP_SYMBOL][responseKey] = subschema as any;
            }
            return resolveExternalValue(
              value,
              getUnpathedErrors(parent),
              subschema as any,
              context,
              info,
            );
          }
          return undefined;
        },
      );
    }
    // No nested merge plan - avoid the recursive call.
    return undefined;
  }

  return handleMaybePromise(
    () => resolve(parent, args, context, info),
    value => {
      // Local resolve bypasses transformResult. Leaf values are already in
      // GraphQL's internal form (e.g. enum READY → 1); do not pass them through
      // resolveExternalValue.parseValue which expects wire-format input.
      const namedReturnType = getNamedType(info.returnType);
      if (isLeafType(namedReturnType)) {
        const mapped = applyLeafOutputTransforms(subschema, info, value, originalSchema);
        parent[responseKey] = mapped;
        if (parent[FIELD_SUBSCHEMA_MAP_SYMBOL]) {
          parent[FIELD_SUBSCHEMA_MAP_SYMBOL][responseKey] = subschema as any;
        }
        return mapped;
      }
      const mapped = applyLeafOutputTransforms(subschema, info, value);
      parent[responseKey] = mapped;
      if (parent[FIELD_SUBSCHEMA_MAP_SYMBOL]) {
        parent[FIELD_SUBSCHEMA_MAP_SYMBOL][responseKey] = subschema as any;
      }
      return resolveExternalValue(
        mapped,
        getUnpathedErrors(parent),
        subschema as any,
        context,
        info,
      );
    },
  );
}

/**
 * Apply MapLeafValues-style output visitors when a deferred field is resolved
 * via the original local resolver (which skips the transformResult pipeline).
 *
 * When `sourceSchema` is provided and visitors exist, serialize leaf values to
 * wire form first so visitors see the same shape as transformResult.
 */
function applyLeafOutputTransforms(
  subschema: GraphQLSchema | SubschemaConfig | Subschema,
  info: GraphQLResolveInfo,
  value: any,
  sourceSchema?: GraphQLSchema,
): any {
  if (value == null) {
    return value;
  }
  const transforms =
    (subschema as Subschema).transforms ?? (subschema as SubschemaConfig).transforms;
  if (!transforms?.length) {
    return value;
  }
  const typeName = getNamedType(info.returnType)?.name;
  if (!typeName) {
    return value;
  }
  let mapped = value;
  const hasVisitor = transforms.some(
    transform => typeof (transform as any).resultVisitorMap?.[typeName] === 'function',
  );
  if (hasVisitor && sourceSchema) {
    const sourceType = sourceSchema.getType(typeName);
    if (
      sourceType != null &&
      isLeafType(sourceType) &&
      typeof sourceType.serialize === 'function'
    ) {
      try {
        const serialized = sourceType.serialize(value);
        if (serialized !== undefined) {
          mapped = serialized;
        }
      } catch {
        // Keep the internal value if serialization fails.
      }
    }
  }
  for (const transform of transforms) {
    const visitor = (transform as any).resultVisitorMap?.[typeName];
    if (typeof visitor === 'function') {
      mapped = visitor(mapped);
    }
  }
  return mapped;
}

function resolveOriginalTypeName(
  originalSchema: GraphQLSchema,
  gatewayTypeName: string,
  fallbackTypeName: string,
): string {
  if (isObjectType(originalSchema.getType(gatewayTypeName))) {
    return gatewayTypeName;
  }
  if (isObjectType(originalSchema.getType(fallbackTypeName))) {
    return fallbackTypeName;
  }
  return gatewayTypeName;
}

function handleResult<TContext extends Record<string, any>>(
  parent: ExternalObject,
  responseKey: string,
  context: TContext,
  info: GraphQLResolveInfo,
  leftOver = getPlanLeftOverFromParent(parent),
) {
  const subschema = getSubschema(parent, responseKey);
  const data = parent[responseKey];
  const unpathedErrors = getUnpathedErrors(parent);

  const resolvedData$ = resolveExternalValue(data, unpathedErrors, subschema, context, info);
  // Handle possible deferred fields if any left over from the previous delegation plan is found
  if (leftOver) {
    const endWork = beginLeftOverWork(leftOver);
    return handleMaybePromise(
      () => resolvedData$,
      resolvedData => {
        parent[responseKey] = resolvedData;
        handleLeftOver(parent, context, info, leftOver);
        return resolvedData;
      },
      undefined,
      endWork,
    );
  }
  return resolvedData$;
}

function handleLeftOver<TContext extends Record<string, any>>(
  parent: ExternalObject,
  context: TContext,
  info: GraphQLResolveInfo,
  leftOver: DelegationPlanLeftOver,
) {
  const stitchingInfo = info.schema.extensions?.stitchingInfo as StitchingInfo;
  let scheduledWork = false;
  if (stitchingInfo) {
    for (const possibleSubschema of leftOver.nonProxiableSubschemas) {
      const parentTypeName = info.parentType.name;
      const selectionSets = new Set<SelectionSetNode>();
      const mergedTypeInfo = stitchingInfo.mergedTypes[parentTypeName];
      const mainSelectionSet = mergedTypeInfo?.selectionSets.get(possibleSubschema);
      if (mainSelectionSet) {
        selectionSets.add(mainSelectionSet);
      }
      // Multi-entry keys live only in entryPointSelectionSets.
      // Without them leftover never sees a merge key for multi-@key targets.
      const entryPointSels = mergedTypeInfo?.entryPointSelectionSets?.get(possibleSubschema);
      if (entryPointSels) {
        for (const entrySel of entryPointSels) {
          selectionSets.add(entrySel);
        }
      }
      for (const fieldNode of leftOver.unproxiableFieldNodes) {
        const fieldName = fieldNode.name.value;
        const fieldSelectionSet =
          mergedTypeInfo?.fieldSelectionSets.get(possibleSubschema)?.[fieldName];
        if (fieldSelectionSet) {
          selectionSets.add(fieldSelectionSet);
        }
      }
      // Wait until the parent is flattened, then check if non proxiable subschemas are satisfied now,
      // then the deferred fields can be resolved
      if (selectionSets.size) {
        scheduledWork = true;
        const selectionSet: SelectionSetNode = {
          kind: Kind.SELECTION_SET,
          selections: Array.from(selectionSets).flatMap(selectionSet => selectionSet.selections),
        };
        const endWork = beginLeftOverWork(leftOver);
        handleMaybePromise(
          () => flattenPromise(parent),
          flattenedParent => {
            handleFlattenedParent(
              flattenedParent,
              parent,
              possibleSubschema,
              selectionSet,
              leftOver,
              stitchingInfo,
              parentTypeName,
              context,
              info,
            );
          },
          undefined,
          endWork,
        );
      }
    }
  }
  // No async work was started (e.g. empty selection sets). Drain so any
  // unsettled leftover deferreds cannot hang the request forever.
  if (!scheduledWork) {
    scheduleLeftOverDrain(leftOver);
  }
}

function handleFlattenedParent<TContext extends Record<string, any>>(
  flattenedParent: ExternalObject,
  leftOverParent: ExternalObject,
  possibleSubschema: Subschema,
  selectionSet: SelectionSetNode,
  leftOver: DelegationPlanLeftOver,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  context: TContext,
  info: GraphQLResolveInfo,
) {
  // If this subschema is satisfied now, try to resolve the deferred fields
  if (parentSatisfiedSelectionSet(flattenedParent, selectionSet, info.schema)) {
    const mergedTypeInfo = stitchingInfo.mergedTypes[parentTypeName];
    const resolver = mergedTypeInfo?.resolvers.get(possibleSubschema);
    if (mergedTypeInfo && resolver) {
      const missingFieldNodes = takeMissingFieldNodes(
        leftOver,
        leftOverParent,
        possibleSubschema,
        mergedTypeInfo,
      );
      if (missingFieldNodes.length) {
        // Extend the left over parent with missing fields
        Object.assign(leftOverParent, flattenedParent);
        const selectionSet: SelectionSetNode = {
          kind: Kind.SELECTION_SET,
          selections: missingFieldNodes,
        };
        const endWork = beginLeftOverWork(leftOver);
        handleMaybePromise(
          () =>
            resolver(
              leftOverParent,
              context,
              // The leftover runs with the field's info. Errors are located on
              // the parent object, the same way an immediate missing field is.
              withMergedObjectPath(info, true),
              possibleSubschema,
              selectionSet,
              info.parentType,
              info.parentType,
            ),
          resolverResult => {
            handleDeferredResolverResult(
              resolverResult,
              possibleSubschema,
              selectionSet,
              leftOverParent,
              leftOver,
              context,
              info,
            );
          },
          error => handleDeferredResolverFailure(leftOver, leftOverParent, error),
          endWork,
        );
      }
    }
  } else {
    // try to resolve the missing fields
    for (const selectionNode of selectionSet.selections) {
      if (selectionNode.kind === Kind.FIELD && selectionNode.selectionSet?.selections?.length) {
        const responseKey = selectionNode.alias?.value ?? selectionNode.name.value;
        const nestedParent = flattenedParent[responseKey];
        const nestedSelectionSet = selectionNode.selectionSet;
        if (nestedParent != null) {
          if (!parentSatisfiedSelectionSet(nestedParent, nestedSelectionSet, info.schema)) {
            async function handleNestedParentItem(nestedParentItem: any, fieldNode: FieldNode) {
              const endWork = beginLeftOverWork(leftOver);
              try {
                const nestedTypeName = nestedParentItem.__typename;
                const sourceSubschema = getSubschema(flattenedParent, responseKey) as Subschema;
                if (sourceSubschema && nestedTypeName) {
                  const variableValues = getCoercedVariableValues(info.variableValues);
                  const delegationPlan = stitchingInfo.mergedTypes[
                    nestedTypeName
                  ]?.delegationPlanBuilder(
                    info.schema,
                    sourceSubschema,
                    variableValues != null && Object.keys(variableValues).length > 0
                      ? variableValues
                      : EMPTY_OBJECT,
                    info.fragments != null && Object.keys(info.fragments).length > 0
                      ? info.fragments
                      : EMPTY_OBJECT,
                    getActualFieldNodes(fieldNode),
                    context,
                    info,
                    nestedParentItem,
                  );
                  if (delegationPlan?.length) {
                    // Later optimize
                    for (const delegationMap of delegationPlan) {
                      for (const [subschema, selectionSet] of delegationMap) {
                        const resolver =
                          stitchingInfo.mergedTypes[nestedTypeName]?.resolvers.get(subschema);
                        if (resolver) {
                          const subschemaTypes =
                            stitchingInfo.mergedTypes[nestedTypeName]!.typeMaps.get(subschema)!;
                          const returnType = subschemaTypes[nestedTypeName];
                          const res = await resolver(
                            nestedParentItem,
                            context,
                            info,
                            subschema,
                            selectionSet,
                            returnType, // returnType
                            info.parentType,
                          );
                          if (res) {
                            handleResolverResult(
                              res,
                              subschema,
                              selectionSet,
                              nestedParentItem,
                              (nestedParentItem[FIELD_SUBSCHEMA_MAP_SYMBOL] ||= new Map()),
                              info,
                              responsePathAsArray(info.path),
                              (nestedParentItem[UNPATHED_ERRORS_SYMBOL] ||= []),
                            );
                          }
                        }
                      }
                    }
                  }
                  if (parentSatisfiedSelectionSet(nestedParent, nestedSelectionSet, info.schema)) {
                    handleFlattenedParent(
                      flattenedParent,
                      leftOverParent,
                      possibleSubschema,
                      selectionSet,
                      leftOver,
                      stitchingInfo,
                      parentTypeName,
                      context,
                      info,
                    );
                  }
                }
              } finally {
                endWork();
              }
            }
            if (Array.isArray(nestedParent)) {
              nestedParent.forEach(nestedParentItem => {
                if (nestedParentItem == null) {
                  return;
                }
                void handleNestedParentItem(nestedParentItem, selectionNode).catch(error =>
                  handleDeferredResolverFailure(leftOver, leftOverParent, error),
                );
              });
            } else {
              void handleNestedParentItem(nestedParent, selectionNode).catch(error =>
                handleDeferredResolverFailure(leftOver, leftOverParent, error),
              );
            }
          }
        }
      }
    }
  }
}

function handleDeferredResolverResult<TContext extends Record<string, any>>(
  resolverResult: ReturnType<MergedTypeResolver>,
  possibleSubschema: Subschema,
  selectionSet: SelectionSetNode,
  leftOverParent: ExternalObject,
  leftOver: DelegationPlanLeftOver,
  context: TContext,
  info: GraphQLResolveInfo,
) {
  handleResolverResult(
    resolverResult,
    possibleSubschema,
    selectionSet,
    leftOverParent,
    leftOverParent[FIELD_SUBSCHEMA_MAP_SYMBOL],
    info,
    responsePathAsArray(info.path).slice(0, -1),
    leftOverParent[UNPATHED_ERRORS_SYMBOL],
  );
  const deferredFields = leftOver.missingFieldsParentDeferredMap.get(leftOverParent);
  if (deferredFields) {
    const stitchingInfo = info.schema.extensions?.stitchingInfo as StitchingInfo;
    const parentTypeName = leftOverParent?.__typename || info.parentType.name;
    const requestedKeys = new Set<string>();
    const clientKeys = getDelegatedClientKeys(info);
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        requestedKeys.add(storedKeyOf(selection, clientKeys));
      }
    }
    for (const [responseKey, deferred] of deferredFields) {
      // after handleResolverResult, check if the field is now usable (null is
      // delivered; undefined placeholders are still missing).
      // A requested field that remains absent is settled too, so we cannot
      // rearm the leftover timer indefinitely.
      if (!isMissingFieldValue(leftOverParent, responseKey) || requestedKeys.has(responseKey)) {
        // Remove it first: handleResult can request the next leftover field and
        // return here before it is done.
        deferredFields.delete(responseKey);
        deferred.resolve(handleResult(leftOverParent, responseKey, context, info, leftOver));
      } else {
        // check if the required fields for this deferred field are now satisfied
        const fieldNodesByType = stitchingInfo?.fieldNodesByField?.[parentTypeName]?.[responseKey];
        if (fieldNodesByType) {
          if (
            fieldNodesByType.every(fieldNode => {
              const requiredKey = fieldNode.alias?.value ?? fieldNode.name.value;
              return !isMissingFieldValue(leftOverParent, requiredKey);
            })
          ) {
            // requirements are satisfied, trigger handleLeftOver to fetch this field
            const endWork = beginLeftOverWork(leftOver);
            setTimeout(() => {
              try {
                handleLeftOver(leftOverParent, context, info, leftOver);
              } finally {
                endWork();
              }
            }, 0);
          }
        }
      }
    }
    // delete map if empty
    if (deferredFields.size === 0) {
      leftOver.missingFieldsParentDeferredMap.delete(leftOverParent);
    }
  }
}

function handleDeferredResolverFailure(
  leftOver: DelegationPlanLeftOver,
  leftOverParent: ExternalObject,
  error: unknown,
) {
  const deferredFields = leftOver.missingFieldsParentDeferredMap.get(leftOverParent);
  if (deferredFields) {
    for (const [_responseKey, deferred] of deferredFields) {
      deferred.reject(error);
    }
    leftOver.missingFieldsParentDeferredMap.delete(leftOverParent);
  }
}

function parentSatisfiedSelectionSet(
  parent: any,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): Set<Subschema> | undefined {
  if (Array.isArray(parent)) {
    const subschemas = new Set<Subschema>();
    for (const item of parent) {
      const satisfied = parentSatisfiedSelectionSet(item, selectionSet, schema);
      if (satisfied === undefined) {
        return undefined;
      }
      for (const subschema of satisfied) {
        subschemas.add(subschema);
      }
    }
    return subschemas;
  }
  if (parent === null) {
    return new Set<Subschema>();
  }
  if (parent === undefined) {
    return undefined;
  }
  const subschemas = new Set<Subschema>();
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const responseKey = selection.alias?.value ?? selection.name.value;
      if (parent[responseKey] === undefined) {
        return undefined;
      }
      if (isExternalObject(parent)) {
        const subschema = getSubschema(parent, responseKey) as Subschema;
        if (subschema) {
          subschemas.add(subschema);
        }
      }
      if (parent[responseKey] === null) {
        continue;
      }
      if (selection.selectionSet != null) {
        const satisfied = parentSatisfiedSelectionSet(
          parent[responseKey],
          selection.selectionSet,
          schema,
        );
        if (satisfied === undefined) {
          return undefined;
        }
        for (const subschema of satisfied) {
          subschemas.add(subschema);
        }
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      // Skip fragments that cannot apply to this runtime object; otherwise
      // requires like `... on Baz { baz } ... on Qux { qux }` fail on a Qux
      // parent because baz is absent (requires-with-fragments).
      if (
        selection.typeCondition &&
        typeof parent.__typename === 'string' &&
        !runtimeTypeMatchesCondition(parent.__typename, selection.typeCondition.name.value, schema)
      ) {
        continue;
      }
      const inlineSatisfied = parentSatisfiedSelectionSet(parent, selection.selectionSet, schema);
      if (inlineSatisfied === undefined) {
        return undefined;
      }
      for (const subschema of inlineSatisfied) {
        subschemas.add(subschema);
      }
    }
  }
  return subschemas;
}

function runtimeTypeMatchesCondition(
  runtimeTypeName: string,
  conditionTypeName: string,
  schema?: GraphQLSchema,
): boolean {
  if (runtimeTypeName === conditionTypeName) {
    return true;
  }
  if (schema == null) {
    return false;
  }
  const conditionType = schema.getType(conditionTypeName);
  const runtimeType = schema.getType(runtimeTypeName);
  if (conditionType == null || runtimeType == null || !isObjectType(runtimeType)) {
    return false;
  }
  if (isAbstractType(conditionType)) {
    return schema.isSubType(conditionType, runtimeType);
  }
  return false;
}

function flattenPromise<T>(data: T): Promise<T> | T {
  if (isPromise(data)) {
    return data.then(flattenPromise);
  }
  if (Array.isArray(data)) {
    return Promise.all(data.map(flattenPromise)) as Promise<T>;
  }
  if (data != null && typeof data === 'object') {
    const jobs: PromiseLike<void>[] = [];
    const newData: any = {};
    for (const key in data) {
      const keyResult = flattenPromise(data[key]);
      if (isPromise(keyResult)) {
        jobs.push(
          keyResult.then(resolvedKeyResult => {
            newData[key] = resolvedKeyResult;
          }),
        );
      } else {
        newData[key] = keyResult;
      }
    }
    if (hasOwn.call(data, OBJECT_SUBSCHEMA_SYMBOL)) {
      newData[OBJECT_SUBSCHEMA_SYMBOL] = data[OBJECT_SUBSCHEMA_SYMBOL];
    }
    if (hasOwn.call(data, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
      newData[FIELD_SUBSCHEMA_MAP_SYMBOL] = data[FIELD_SUBSCHEMA_MAP_SYMBOL];
    }
    if (hasOwn.call(data, UNPATHED_ERRORS_SYMBOL)) {
      newData[UNPATHED_ERRORS_SYMBOL] = data[UNPATHED_ERRORS_SYMBOL];
    }
    if (jobs.length) {
      return Promise.all(jobs).then(() => newData);
    }
    return newData;
  }
  return data;
}

/**
 * Tracks in-flight leftover work (flatten, entity fetch, nested leftover,
 * setTimeout retries). When the queue drains and deferreds remain unsettled,
 * reject them so the request cannot hang forever on an unresolvable leftover.
 */
type LeftOverWorkState = {
  pending: number;
  drainScheduled: boolean;
};

const leftOverWorkState = new WeakMap<DelegationPlanLeftOver, LeftOverWorkState>();

function getLeftOverWorkState(leftOver: DelegationPlanLeftOver): LeftOverWorkState {
  let state = leftOverWorkState.get(leftOver);
  if (!state) {
    state = { pending: 0, drainScheduled: false };
    leftOverWorkState.set(leftOver, state);
  }
  return state;
}

function beginLeftOverWork(leftOver: DelegationPlanLeftOver): () => void {
  const state = getLeftOverWorkState(leftOver);
  state.pending++;
  let ended = false;
  return () => {
    if (ended) {
      return;
    }
    ended = true;
    state.pending--;
    scheduleLeftOverDrain(leftOver);
  };
}

function scheduleLeftOverDrain(leftOver: DelegationPlanLeftOver): void {
  const state = getLeftOverWorkState(leftOver);
  if (state.drainScheduled) {
    return;
  }
  state.drainScheduled = true;
  queueMicrotask(() => {
    state.drainScheduled = false;
    if (state.pending > 0) {
      return;
    }
    rejectOrphanedLeftOverDeferreds(leftOver);
  });
}

function rejectOrphanedLeftOverDeferreds(leftOver: DelegationPlanLeftOver): void {
  for (const [parent, deferredFields] of leftOver.missingFieldsParentDeferredMap) {
    if (!deferredFields.size) {
      leftOver.missingFieldsParentDeferredMap.delete(parent);
      continue;
    }
    for (const [responseKey, deferred] of deferredFields) {
      const ctx = leftOverDeferredContext.get(deferred);
      deferred.reject(
        new GraphQLError(buildSatisfiabilityErrorMessage(leftOver, responseKey, ctx, parent), {
          extensions: {
            code: 'SATISFIABILITY_ERROR',
          },
        }),
      );
      leftOverDeferredContext.delete(deferred);
    }
    deferredFields.clear();
    leftOver.missingFieldsParentDeferredMap.delete(parent);
  }
}

type LeftOverDeferredContext = {
  parentTypeName: string;
  fieldName: string;
  responseKey: string;
  path: Array<string | number>;
  sourceSubschema: Subschema | undefined;
};

const leftOverDeferredContext = new WeakMap<
  { promise: Promise<unknown> },
  LeftOverDeferredContext
>();

function formatSubschemaLabel(
  subschema: Subschema | SubschemaConfig | undefined,
  fallback: string,
): string {
  const name = subschema?.name;
  if (name) {
    return `subschema "${name}"`;
  }
  return fallback;
}

/**
 * Build a nested selection snippet from a response path, skipping list indices
 * so the message reads like Apollo composition satisfiability errors.
 */
function printPathAsQuerySelection(path: ReadonlyArray<string | number>): string {
  const fields = path.filter((segment): segment is string => {
    return typeof segment === 'string';
  });
  if (fields.length === 0) {
    return '{\n}';
  }
  const lines: string[] = ['{'];
  for (let i = 0; i < fields.length; i++) {
    const pad = '  '.repeat(i + 1);
    if (i === fields.length - 1) {
      lines.push(`${pad}${fields[i]}`);
    } else {
      lines.push(`${pad}${fields[i]} {`);
    }
  }
  for (let i = fields.length - 1; i >= 1; i--) {
    lines.push(`${'  '.repeat(i)}}`);
  }
  lines.push('}');
  return lines.join('\n');
}

function buildSatisfiabilityErrorMessage(
  leftOver: DelegationPlanLeftOver,
  responseKey: string,
  ctx: LeftOverDeferredContext | undefined,
  parent: ExternalObject,
): string {
  const parentTypeName =
    ctx?.parentTypeName || (typeof parent?.__typename === 'string' ? parent.__typename : 'Object');
  const fieldName = ctx?.fieldName || responseKey;
  const qualifiedField = `${parentTypeName}.${fieldName}`;
  const path = ctx?.path?.length ? ctx.path : [responseKey];
  const selection = printPathAsQuerySelection(path);

  const sourceSubschema =
    ctx?.sourceSubschema || (parent[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined);
  const sourceLabel = formatSubschemaLabel(sourceSubschema, 'the current subschema');

  const reasons: string[] = [`- cannot find field "${qualifiedField}".`];
  for (const target of leftOver.nonProxiableSubschemas) {
    const targetLabel = formatSubschemaLabel(target, 'another subschema');
    const mergeConfig = target.merge?.[parentTypeName];
    const keyFields = mergeConfig?.selectionSet?.trim();
    const keyPhrase = keyFields
      ? `using key fields ${keyFields} of "${parentTypeName}"`
      : `using key fields of "${parentTypeName}"`;
    reasons.push(
      `- cannot move to ${targetLabel} ${keyPhrase}; the key field(s) cannot be resolved from ${sourceLabel}.`,
    );
  }

  return (
    `The following field cannot be satisfied by the subschemas:\n` +
    `${selection}\n` +
    `because:\n` +
    `- from ${sourceLabel}:\n` +
    reasons.map(reason => `  ${reason}`).join('\n')
  );
}
