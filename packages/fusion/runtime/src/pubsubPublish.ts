import {
  getVariableValues,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { variableValuesForGetArgumentValues } from '@graphql-mesh/utils';
import {
  buildPubSubEntityResolutionMap,
  setStitchPublishResult,
  stripInjectedPubSubKeys,
  type InjectPubSubPublishKeysResult,
  type StitchPublishResultFn,
} from '@graphql-tools/stitch';
import {
  coerceGetVariableValuesResult,
  getOperationASTFromRequest,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import {
  getPubsubPublishMetadata,
  metadataNeedsFieldArgs,
  type PubSubLike,
  type PubsubPublishMetadata,
} from './pubsub/metadata.js';
import { publishAlongResult } from './pubsub/publish/walk.js';

export type { PubsubPublishMetadata } from './pubsub/metadata.js';
export { getPubsubPublishMetadata } from './pubsub/metadata.js';

function isMutationRequest(request: ExecutionRequest): boolean {
  if (request.operationType === 'mutation') {
    return true;
  }
  return getOperationASTFromRequest(request)?.operation === 'mutation';
}

export type HandlePubSubPublishOptions = {
  /**
   * When true, `request.variables` are already coerced (stitch backbone
   * `variableValues`). Skip a second `getVariableValues` so custom scalars that
   * reject their own output still resolve `$args` topic strings.
   */
  variablesAlreadyCoerced?: boolean;
  /**
   * Pre-strip mutation bag with inject aliases. Keyed stubs / topic materialize
   * read this; unkeyed client-shape projection uses `result.data`.
   */
  rawData?: Record<string, unknown>;
};

/**
 * Walk a Mutation result and fire `@pubsubPublish`. Used by the stitch
 * plan/execute publisher callback (fusion attaches it via
 * {@link wrapExecutorWithPubsubPublish}).
 */
export function handleResultWithPubSubPublish(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  request: ExecutionRequest,
  result: ExecutionResult,
  inject: InjectPubSubPublishKeysResult = {
    document: request.document,
    didInject: false,
    keyAliasPrefix: '__pubsubPublishKey_',
    typenameAlias: '__pubsubPublishTypename',
  },
  options?: HandlePubSubPublishOptions,
) {
  if (!isMutationRequest(request) || result.data == null) {
    return result;
  }

  const pubsub = (request.context as { pubsub?: PubSubLike } | undefined)?.pubsub;
  if (pubsub != null && metadata.size) {
    const operation = getOperationASTFromRequest(request) as OperationDefinitionNode | null;
    if (operation?.selectionSet) {
      const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
      for (const def of request.document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
          fragments[def.name.value] = def;
        }
      }

      let requestForWalk = request;
      let variableValuesForCollect: any = {
        coerced: (request.variables ?? {}) as Record<string, unknown>,
        sources: Object.create(null),
      };
      let variableValuesForArgs: unknown = request.variables ?? {};
      let resolveFieldArgs = false;

      if (metadataNeedsFieldArgs(metadata)) {
        if (options?.variablesAlreadyCoerced) {
          const flatCoerced = (request.variables ?? {}) as Record<string, unknown>;
          variableValuesForCollect = {
            coerced: flatCoerced,
            sources: Object.create(null),
          };
          variableValuesForArgs = flatCoerced;
          resolveFieldArgs = true;
        } else {
          const coercedVariables = getVariableValues(
            schema,
            operation.variableDefinitions || [],
            request.variables || {},
          );
          const normalized = coerceGetVariableValuesResult(coercedVariables);
          if (!('errors' in normalized)) {
            const flatCoerced = normalized.variableValues.coerced as Record<string, unknown>;
            // collectFields / @include/@skip need defaults applied like execution.
            requestForWalk = { ...request, variables: flatCoerced };
            variableValuesForCollect = {
              coerced: flatCoerced,
              sources: normalized.variableValues.sources ?? Object.create(null),
            };
            variableValuesForArgs = variableValuesForGetArgumentValues(normalized);
            resolveFieldArgs = true;
          }
        }
      }

      // Publish walks the original client document so injected aliases are not
      // treated as publish fields; values still carry injected keys for stubs.
      const walkDocument = inject.didInject
        ? { ...requestForWalk, document: request.document }
        : requestForWalk;

      publishAlongResult(
        {
          schema,
          fragments,
          variableValuesForCollect,
          variableValuesForArgs,
          resolveFieldArgs,
          metadata,
          pubsub,
          request: walkDocument,
          injectCtx: {
            keyAliasPrefix: inject.keyAliasPrefix,
            typenameAlias: inject.typenameAlias,
          },
          rawData: options?.rawData,
        },
        result.data as Record<string, unknown>,
      );
    }
  }

  if (!inject.didInject) {
    return result;
  }
  // Strip injected aliases even when `pubsub` was absent so clients never see
  // gateway-only key aliases.
  return {
    ...result,
    data: stripInjectedPubSubKeys(result.data, {
      didInject: true,
      keyAliasPrefix: inject.keyAliasPrefix,
      typenameAlias: inject.typenameAlias,
      schema,
      document: inject.document,
      operationName: request.operationName,
    }) as ExecutionResult['data'],
  };
}

function createStitchPublishResultCallback(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
): StitchPublishResultFn {
  return ({
    data,
    rawData,
    publish,
    requestDocument,
    operationName,
    context,
    variableValues,
    rootValue,
  }) => {
    const pubsub = (context as { pubsub?: PubSubLike } | undefined)?.pubsub;
    if (pubsub == null || !metadata.size) {
      return;
    }
    const request: ExecutionRequest = {
      document: requestDocument,
      operationName: operationName ?? undefined,
      context,
      variables: variableValues,
      rootValue,
    };
    // `data` is client-projected; `rawData` keeps inject aliases for keyed stubs.
    handleResultWithPubSubPublish(
      schema,
      metadata,
      request,
      { data },
      {
        document: requestDocument,
        didInject: publish.didInjectKeys,
        keyAliasPrefix: publish.keyAliasPrefix,
        typenameAlias: publish.typenameAlias,
      },
      { variablesAlreadyCoerced: true, rawData },
    );
  };
}

/**
 * Wrap a unified-graph executor so Mutation results fire `@pubsubPublish`.
 * No-op when the schema has no such directive.
 *
 * Publish is owned by the stitch plan/execute path: plan injects keys and
 * records descriptors; execute invokes the attached publisher callback then
 * strips aliases. This wrap only attaches that callback onto the caller's
 * context instance via {@link setStitchPublishResult} (no clone, no post-executor walk).
 */
export function wrapExecutorWithPubsubPublish(schema: GraphQLSchema, executor: Executor): Executor {
  const entityResolutionMap = buildPubSubEntityResolutionMap(schema);
  const metadata = getPubsubPublishMetadata(schema, entityResolutionMap);
  if (!metadata.size) {
    return executor;
  }
  const publishCallback = createStitchPublishResultCallback(schema, metadata);

  return function pubsubPublishExecutor(request) {
    const context = request.context;
    if (context == null || typeof context !== 'object') {
      return executor(request);
    }
    const pubsub = (context as { pubsub?: PubSubLike }).pubsub;
    // No pubsub: leave context untouched (no publish callback, no strip).
    if (pubsub == null) {
      return executor(request);
    }

    // Attach on the caller's context (Symbol when extensible, WeakMap fallback
    // when frozen) so private-field class instances keep their identity.
    setStitchPublishResult(context, publishCallback);
    return executor(request);
  };
}
