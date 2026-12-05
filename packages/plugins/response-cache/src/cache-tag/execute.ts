import type { DocumentNode, ExecutionArgs, ExecutionResult, GraphQLSchema } from 'graphql';
import { getOperationAST } from 'graphql';
import { isAsyncIterable } from '@envelop/core';
import type { Logger } from '@graphql-hive/logger';
import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { extractEntityCacheTagsAndStripResult } from './extract-tags.js';
import { injectCacheTagKeyFields } from './inject-keys.js';
import { invalidateResponseCacheByTags } from './invalidate.js';
import { collectQueryFieldCacheTags } from './query-tags.js';
import { collectResponseKeyFieldNames } from './response-keys.js';
import { getSchemaCacheTagHints } from './schema-hints.js';

type ExecuteFn = (
  args: ExecutionArgs,
) => MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>>;

export function applyCacheTagExecuteHooks(params: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  variableValues?: Record<string, unknown> | null;
  context: unknown;
  executeFn: ExecuteFn;
  setExecuteFn: (fn: ExecuteFn) => void;
  operationTagsByContext: WeakMap<object, Set<string>>;
  invalidateViaMutation?: boolean;
  meshCache?: KeyValueCache;
  log?: Logger;
}): void {
  const {
    schema,
    document,
    operationName,
    variableValues,
    context,
    executeFn,
    setExecuteFn,
    operationTagsByContext,
    invalidateViaMutation,
    meshCache,
    log,
  } = params;

  const cacheTagHints = getSchemaCacheTagHints(schema);
  if (!cacheTagHints.hasAnyTags) {
    return;
  }

  const operation = getOperationAST(document, operationName ?? undefined);
  if (operation?.operation === 'query') {
    const queryTags = collectQueryFieldCacheTags({
      schema,
      document,
      operationName,
      variableValues,
      hints: cacheTagHints,
    });
    if (context && typeof context === 'object' && queryTags.size > 0) {
      operationTagsByContext.set(context as object, queryTags);
    }
    if (cacheTagHints.hasAnyObjectTags) {
      const responseKeyToFieldNames = collectResponseKeyFieldNames(document, schema, operationName);
      setExecuteFn(execArgs => {
        const injected = injectCacheTagKeyFields(
          execArgs.document,
          execArgs.schema,
          cacheTagHints,
          execArgs.operationName,
        );
        return handleMaybePromise(
          () => executeFn({ ...execArgs, document: injected.document }),
          execResult => {
            if (!execResult || isAsyncIterable(execResult) || !execResult.data) {
              return execResult;
            }
            const { data, tags } = extractEntityCacheTagsAndStripResult(
              execResult.data,
              cacheTagHints,
              {
                didInject: injected.didInject,
                keyAliasPrefix: injected.keyAliasPrefix,
                typenameAlias: injected.typenameAlias,
                responseKeyToFieldNames,
              },
            );
            if (context && typeof context === 'object' && tags.size > 0) {
              let existing = operationTagsByContext.get(context as object);
              if (!existing) {
                existing = new Set();
                operationTagsByContext.set(context as object, existing);
              }
              for (const tag of tags) {
                existing.add(tag);
              }
            }
            return { ...execResult, data };
          },
        );
      });
    }
    return;
  }

  if (
    operation?.operation === 'mutation' &&
    invalidateViaMutation !== false &&
    cacheTagHints.hasAnyObjectTags &&
    meshCache
  ) {
    const responseKeyToFieldNames = collectResponseKeyFieldNames(document, schema, operationName);
    const logInvalidationFailure = (err: unknown) => {
      if (log?.error) {
        log.error(
          err,
          '[useMeshResponseCache] Failed to invalidate @cacheTag entries after mutation',
        );
      }
    };
    setExecuteFn(execArgs => {
      const injected = injectCacheTagKeyFields(
        execArgs.document,
        execArgs.schema,
        cacheTagHints,
        execArgs.operationName,
      );
      return handleMaybePromise(
        () => executeFn({ ...execArgs, document: injected.document }),
        execResult => {
          if (!execResult || isAsyncIterable(execResult) || !execResult.data) {
            return execResult;
          }
          const { data, tags } = extractEntityCacheTagsAndStripResult(
            execResult.data,
            cacheTagHints,
            {
              didInject: injected.didInject,
              keyAliasPrefix: injected.keyAliasPrefix,
              typenameAlias: injected.typenameAlias,
              responseKeyToFieldNames,
            },
          );
          const cleanedResult = { ...execResult, data };
          if (tags.size > 0) {
            try {
              const invalidation = invalidateResponseCacheByTags(meshCache, tags);
              if (isPromise(invalidation)) {
                return invalidation.then(
                  () => cleanedResult,
                  err => {
                    logInvalidationFailure(err);
                    return cleanedResult;
                  },
                );
              }
            } catch (err) {
              logInvalidationFailure(err);
            }
          }
          return cleanedResult;
        },
      );
    });
  }
}
