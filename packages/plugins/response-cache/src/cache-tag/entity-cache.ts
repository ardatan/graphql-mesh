import type { ExecutionResult } from 'graphql';
import { print } from 'graphql';
import type { KeyValueCache } from '@graphql-mesh/types';
import { isAsyncIterable } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import { getSchemaCacheTagHints } from './schema-hints.js';
import { writeResponseCacheEntry } from './write.js';

export const ENTITY_CACHE_ID_PREFIX = 'entity:';

function stableStringify(value: unknown): string {
  if (value == null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Deterministic non-cryptographic hex digest (FNV-1a 32-bit, doubled) for cache keys. */
function hashMaterial(material: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < material.length; i++) {
    const c = material.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function buildSubgraphEntityCacheKey(params: {
  subgraphName: string;
  document: unknown;
  variables?: Record<string, unknown> | null;
  operationName?: string | null;
}): string {
  const documentStr =
    typeof params.document === 'string'
      ? params.document
      : params.document &&
          typeof params.document === 'object' &&
          'kind' in (params.document as object)
        ? print(params.document as Parameters<typeof print>[0])
        : stableStringify(params.document);
  const material = stableStringify({
    subgraph: params.subgraphName,
    document: documentStr,
    variables: params.variables ?? null,
    operationName: params.operationName ?? null,
  });
  return `${ENTITY_CACHE_ID_PREFIX}${params.subgraphName}:${hashMaterial(material)}`;
}

function collectStaticTagsFromSubgraphResult(
  subgraphSchema: { getTypeMap?: () => Record<string, unknown> } | undefined,
  result: ExecutionResult,
): Set<string> {
  const tags = new Set<string>();
  if (!subgraphSchema || typeof (subgraphSchema as any).getQueryType !== 'function') {
    return tags;
  }
  const hints = getSchemaCacheTagHints(subgraphSchema as any);
  if (!hints.hasAnyTags) {
    return tags;
  }
  // Prefer static object-type tags present on entities returned in this subgraph payload.
  // Full {$key.*} evaluation for subgraph results is deferred; static tags still enable
  // tag-based eviction of cached subgraph responses.
  for (const templates of hints.objectTypes.values()) {
    for (const template of templates) {
      if (!template.hasKeyPlaceholders && !template.hasArgsPlaceholders) {
        tags.add(template.format);
      }
    }
  }
  for (const templates of hints.queryFields.values()) {
    for (const template of templates) {
      if (!template.hasKeyPlaceholders && !template.hasArgsPlaceholders) {
        tags.add(template.format);
      }
    }
  }
  if (result.errors?.length) {
    tags.clear();
  }
  return tags;
}

/**
 * Opt-in Mesh plugin hook that caches complete subgraph ExecutionResults under
 * `response-cache:entity:<subgraph>:<hash>` and indexes static `@cacheTag` values so
 * {@link invalidateResponseCacheByTags} can evict them. Does not replace full-operation
 * response caching.
 */
export function createEntityCacheSubgraphHook(params: {
  meshCache: KeyValueCache;
  ttlMs: number;
  enabled: boolean;
}) {
  if (!params.enabled) {
    return undefined;
  }
  const { meshCache, ttlMs } = params;

  return function onSubgraphExecute(payload: {
    subgraph: unknown;
    subgraphName: string;
    executionRequest: {
      document?: unknown;
      query?: unknown;
      variables?: Record<string, unknown> | null;
      operationName?: string | null;
    };
    setExecutor: (executor: (req: any) => any) => void;
    executor: (req: any) => any;
  }) {
    const document = payload.executionRequest.document ?? payload.executionRequest.query;
    const cacheKey = buildSubgraphEntityCacheKey({
      subgraphName: payload.subgraphName,
      document,
      variables: payload.executionRequest.variables,
      operationName: payload.executionRequest.operationName,
    });
    const payloadKey = `response-cache:${cacheKey}`;

    return handleMaybePromise(
      () => meshCache.get(payloadKey),
      cached => {
        if (cached != null && typeof cached === 'object') {
          payload.setExecutor(() => cached as ExecutionResult);
          return;
        }
        const baseExecutor = payload.executor;
        payload.setExecutor(req => {
          return handleMaybePromise(
            () => baseExecutor(req),
            result => {
              if (isAsyncIterable(result) || result == null) {
                return result;
              }
              const executionResult = result as ExecutionResult;
              if (executionResult.errors?.length) {
                return executionResult;
              }
              const tags = collectStaticTagsFromSubgraphResult(
                payload.subgraph as any,
                executionResult,
              );
              const pending = new Map<string, Set<string>>();
              if (tags.size > 0) {
                pending.set(cacheKey, tags);
              }
              const writeJob = writeResponseCacheEntry({
                meshCache,
                responseId: cacheKey,
                data: executionResult,
                entities: [],
                ttl: ttlMs,
                pendingTagsByCacheKey: pending,
              });
              if (isPromise(writeJob)) {
                return Promise.resolve(writeJob).then(
                  () => executionResult,
                  () => executionResult,
                );
              }
              return executionResult;
            },
          );
        });
      },
    );
  };
}
