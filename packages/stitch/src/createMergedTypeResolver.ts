import {
  getNamedType,
  GraphQLList,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type OperationTypeNode,
} from 'graphql';
import { batchDelegateToSchema } from '@graphql-tools/batch-delegate';
import {
  delegateToSchema,
  pathOfMergedObject,
  type MergedTypeConfig,
  type MergedTypeResolver,
  type MergedTypeResolverOptions,
  type Subschema,
} from '@graphql-tools/delegate';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { createSharedCacheKeyFn } from './backbone/representationIdentity.js';
import { entryPointAppliesToParent } from './entryPointAppliesToParent.js';

function infoForMergedObject(
  mergedType: GraphQLOutputType,
  info: GraphQLResolveInfo,
): GraphQLResolveInfo {
  const path = pathOfMergedObject(getNamedType(mergedType).name, info);
  return path === info.path ? info : { ...info, path };
}

function getMergeOperation(
  info: GraphQLResolveInfo,
  subschema: Subschema<any, any, any, any>,
  fieldName: string | undefined,
): OperationTypeNode {
  // Preserve mutation only when the merge entry point lives on Mutation
  // (graphql-tools#4549). Federation `_entities` and other Query-only merge
  // fields must stay on query even when the gateway operation is a mutation.
  // Subscriptions always merge via query — you cannot re-subscribe for entity fields.
  if (info.operation.operation !== 'mutation' || fieldName == null) {
    return 'query' as OperationTypeNode;
  }
  const schema = subschema.transformedSchema;
  if (schema.getMutationType()?.getFields()[fieldName] != null) {
    return 'mutation' as OperationTypeNode;
  }
  return 'query' as OperationTypeNode;
}

/**
 * Overlay a single entryPoint on the parent merge config so shared
 * `key` / `argsFromKeys` / `valuesFromResults` / `dataLoaderOptions` /
 * `args` / `fieldName` defaults are preserved.
 */
export type OverlayMergedTypeEntryPointResult<TContext extends Record<string, any> = any> =
  MergedTypeResolverOptions & {
    selectionSet?: string;
    key?: (originalResult: any) => any;
    resolve?: MergedTypeResolver<TContext>;
  };

export function overlayMergedTypeEntryPoint<TContext extends Record<string, any> = any>(
  mergedTypeConfig: MergedTypeConfig<any, any, TContext>,
  entryPoint: MergedTypeResolverOptions & {
    selectionSet?: string;
    key?: (originalResult: any) => any;
    resolve?: MergedTypeResolver<any>;
  },
): OverlayMergedTypeEntryPointResult<TContext> {
  const {
    entryPoints: _entryPoints,
    fields: _fields,
    canonical: _canonical,
    ...parentDefaults
  } = mergedTypeConfig as MergedTypeConfig<any, any, TContext> & Record<string, unknown>;
  return {
    ...(parentDefaults as OverlayMergedTypeEntryPointResult<TContext>),
    ...(entryPoint as OverlayMergedTypeEntryPointResult<TContext>),
  };
}

/**
 * Multi-key merge on one subschema: try each entryPoint's `key` until one
 * returns a non-null value, then batchDelegate with that entry's fieldName.
 */
export function createMultiEntryMergedTypeResolver<TContext extends Record<string, any> = any>(
  mergedTypeConfig: MergedTypeConfig<any, any, TContext>,
  mergedType?: GraphQLOutputType | string,
): MergedTypeResolver<TContext> | undefined {
  const entryPoints = mergedTypeConfig.entryPoints;
  if (entryPoints == null || entryPoints.length < 2) {
    return mergedTypeConfig.resolve ?? createMergedTypeResolver(mergedTypeConfig, mergedType);
  }
  const overlays = entryPoints.map(ep =>
    overlayMergedTypeEntryPoint<TContext>(mergedTypeConfig, ep),
  );
  const cacheKeyFnOf = (overlay: MergedTypeResolverOptions) =>
    overlay.dataLoaderOptions?.cacheKeyFn;
  const shared = createSharedCacheKeyFn(overlays.map(cacheKeyFnOf));
  const prepared = overlays.map(entryPoint => {
    const cacheKeyFn = cacheKeyFnOf(entryPoint);
    // Entry points with the same field share one loader.
    const sharesLoader = overlays.some(
      other => other.fieldName === entryPoint.fieldName && cacheKeyFnOf(other) !== cacheKeyFn,
    );
    const overlay = sharesLoader
      ? {
          ...entryPoint,
          dataLoaderOptions: { ...entryPoint.dataLoaderOptions, cacheKeyFn: shared.cacheKeyFn },
        }
      : entryPoint;
    return {
      entryPoint: overlay,
      ownCacheKeyFn: sharesLoader ? cacheKeyFn : undefined,
      resolver: overlay.resolve ?? createMergedTypeResolver<TContext>(overlay, mergedType),
    };
  });
  if (prepared.every(p => p.resolver == null)) {
    return undefined;
  }
  return function multiEntryMergedTypeResolver(
    originalResult,
    context,
    info,
    subschema,
    selectionSet,
    _key,
    type,
    skipTypeMerging = true,
  ) {
    const tryAt = (i: number): ReturnType<MergedTypeResolver<TContext>> => {
      if (i >= prepared.length) {
        return originalResult;
      }
      const { entryPoint: ep, ownCacheKeyFn, resolver } = prepared[i]!;
      if (resolver == null || !entryPointAppliesToParent(ep, originalResult)) {
        return tryAt(i + 1);
      }
      // Batched entries expose `key`; single-result entries use `args` only.
      if (ep.key == null) {
        return resolver(
          originalResult,
          context,
          info,
          subschema,
          selectionSet,
          undefined,
          type,
          skipTypeMerging,
        );
      }
      return handleMaybePromise(
        () => ep.key!(originalResult),
        key => {
          if (key == null) {
            return tryAt(i + 1);
          }
          shared.rememberKey(key, ownCacheKeyFn);
          return resolver(
            originalResult,
            context,
            info,
            subschema,
            selectionSet,
            key,
            type,
            skipTypeMerging,
          );
        },
      );
    };
    return tryAt(0);
  };
}

export function createMergedTypeResolver<TContext extends Record<string, any> = any>(
  mergedTypeResolverOptions: MergedTypeResolverOptions,
  mergedType?: GraphQLOutputType | string,
): MergedTypeResolver<TContext> | undefined {
  const { fieldName, argsFromKeys, valuesFromResults, args } = mergedTypeResolverOptions;

  function getType(info: GraphQLResolveInfo): GraphQLOutputType {
    if (!mergedType) {
      return getNamedType(info.returnType);
    }
    if (typeof mergedType === 'string') {
      return info.schema.getType(mergedType) as GraphQLOutputType;
    }
    return mergedType;
  }

  if (argsFromKeys != null) {
    return function mergedBatchedTypeResolver(
      _originalResult,
      context,
      info,
      subschema,
      selectionSet,
      key,
      type = getType(info),
      skipTypeMerging = true,
    ) {
      // The resolver may be called with the missing field's info. Delegation
      // loads fields onto the parent, so errors are located on that parent.
      const delegationInfo = infoForMergedObject(type, info);
      // Classic merge keeps the upload scan: args / argsFromKeys / transforms
      // can still introduce uploads. Opt in via batchDelegateToSchema({ noFiles })
      // when the integration can vouch for the finalized request.
      return batchDelegateToSchema({
        schema: subschema,
        operation: getMergeOperation(delegationInfo, subschema, fieldName),
        fieldName,
        returnType: new GraphQLList(type),
        key,
        argsFromKeys,
        valuesFromResults,
        selectionSet,
        context,
        info: delegationInfo,
        skipTypeMerging,
        dataLoaderOptions: mergedTypeResolverOptions.dataLoaderOptions,
      });
    };
  }

  if (args != null) {
    return function mergedTypeResolver(
      originalResult,
      context,
      info,
      subschema,
      selectionSet,
      _key,
      type = getType(info),
      skipTypeMerging = true,
    ) {
      const delegationInfo = infoForMergedObject(type, info);
      return delegateToSchema({
        schema: subschema,
        operation: getMergeOperation(delegationInfo, subschema, fieldName),
        fieldName,
        returnType: type,
        args: args(originalResult),
        selectionSet,
        context,
        info: delegationInfo,
        skipTypeMerging,
      });
    };
  }

  return undefined;
}
