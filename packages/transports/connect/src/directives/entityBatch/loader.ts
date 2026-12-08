import type { GraphQLResolveInfo } from 'graphql';
import DataLoader from 'dataloader';
import {
  fakePromise,
  handleMaybePromise,
  iterateAsync,
} from '@whatwg-node/promise-helpers';
import { entityBatchIdentityKey, rematchEntityBatchResults } from './rematch.js';

/** Root marker: type-level batch execute passes representations via this symbol. */
export const MESH_CONNECT_ENTITY_BATCH = Symbol.for('mesh.connect.entityBatch');

/**
 * Keep first representation per key for the HTTP `$batch` payload. Duplicate
 * refs still rematch from the full chunk (same row reused).
 */
function uniqueRepresentationsByKey(
  reps: readonly Record<string, any>[],
  keyPaths: readonly string[],
): Record<string, any>[] {
  if (!keyPaths.length) {
    return reps.slice();
  }
  const out: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (const rep of reps) {
    const key = entityBatchIdentityKey(rep, keyPaths);
    if (key == null) {
      out.push(rep);
      continue;
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(rep);
  }
  return out;
}

/** Field resolver used to run one Connect HTTP for a batch of representations. */
export type EntityBatchFieldResolveFn = (
  root: any,
  args: Record<string, any>,
  context: any,
  info: GraphQLResolveInfo,
) => any;

/** Federation `resolveReference` shape: `(reference, context, info)`. */
export type EntityBatchResolveReferenceFn = (
  reference: any,
  context: any,
  info: GraphQLResolveInfo,
) => any;

function chunkArray<T>(items: readonly T[], maxSize: number | undefined): T[][] {
  if (maxSize == null || maxSize < 1 || items.length <= maxSize) {
    return [items.slice()];
  }
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += maxSize) {
    out.push(items.slice(i, i + maxSize));
  }
  return out;
}

/**
 * Wrap a type-level Connect resolver so many `resolveReference` calls coalesce
 * into one HTTP with `$batch`, then rematch rows by key paths.
 */
export function createEntityBatchResolveReference(opts: {
  resolve: EntityBatchFieldResolveFn;
  keyPaths: readonly string[];
  maxSize?: number;
}): EntityBatchResolveReferenceFn {
  const { resolve, keyPaths, maxSize } = opts;
  const loaders = new WeakMap<object, DataLoader<Record<string, any>, any>>();
  // Stable fallback - `context ?? {}` would allocate per call and defeat coalescing
  // when tests / execute omit contextValue (same pattern as OData batch fetch).
  const noContextKey = Object.freeze({});

  const getLoader = (context: any, info: GraphQLResolveInfo) => {
    const ctxKey =
      context != null && typeof context === 'object'
        ? context
        : info != null && typeof info === 'object'
          ? info
          : noContextKey;
    let loader = loaders.get(ctxKey);
    if (!loader) {
      loader = new DataLoader<Record<string, any>, any>(
        representations => {
          const refs = representations as Record<string, any>[];
          const results: Array<Record<string, any> | null | Error> = new Array(refs.length);
          const chunks = chunkArray(refs, maxSize);
          let offset = 0;
          // Sequential chunks (maxSize pages): sync resolve stays sync via helpers.
          // DataLoader requires PromiseLike; fakePromise wraps sync MaybePromise results.
          return fakePromise(
            handleMaybePromise(
              () =>
                iterateAsync(chunks, chunk => {
                  const chunkOffset = offset;
                  offset += chunk.length;
                  const httpChunk = uniqueRepresentationsByKey(chunk, keyPaths);
                  return handleMaybePromise(
                    () =>
                      resolve(
                        { [MESH_CONNECT_ENTITY_BATCH]: httpChunk },
                        {},
                        context,
                        info,
                      ),
                    selected => {
                      const matched = rematchEntityBatchResults(chunk, selected, keyPaths);
                      for (let i = 0; i < matched.length; i++) {
                        results[chunkOffset + i] = matched[i];
                      }
                    },
                    err => {
                      const error = err instanceof Error ? err : new Error(String(err));
                      for (let i = 0; i < chunk.length; i++) {
                        results[chunkOffset + i] = error;
                      }
                    },
                  );
                }),
              () => results,
            ),
          );
        },
        {
          // Entity refs are objects; identity within one GraphQL operation tick.
          cache: false,
        },
      );
      loaders.set(ctxKey, loader);
    }
    return loader;
  };

  return (reference, context, info) => {
    if (reference == null || typeof reference !== 'object') {
      return null;
    }
    return getLoader(context, info).load(reference as Record<string, any>);
  };
}

export function readEntityBatchRepresentations(root: unknown): Record<string, any>[] | undefined {
  if (root == null || typeof root !== 'object') {
    return undefined;
  }
  const reps = (root as Record<symbol, unknown>)[MESH_CONNECT_ENTITY_BATCH];
  return Array.isArray(reps) ? (reps as Record<string, any>[]) : undefined;
}
