import DataLoader from 'dataloader';
import type { GraphQLResolveInfo } from 'graphql';
import { chunkByMaxSize } from '@graphql-mesh/json-selection';
import { fakePromise, handleMaybePromise, iterateAsync } from '@whatwg-node/promise-helpers';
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

type LoaderBucket = {
  loader: DataLoader<Record<string, any>, any>;
  infoByRef: WeakMap<object, GraphQLResolveInfo>;
};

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
  // Prefer GraphQL context; without it, scope by `info.variableValues` so each
  // `execute()` call (new coerced vars object) gets its own loader. Concurrent
  // executes that omit context therefore cannot coalesce on a shared AST.
  const loaders = new WeakMap<object, LoaderBucket>();

  const createBucket = (context: any, fallbackInfo: GraphQLResolveInfo): LoaderBucket => {
    const infoByRef = new WeakMap<object, GraphQLResolveInfo>();
    const loader = new DataLoader<Record<string, any>, any>(
      representations => {
        const refs = representations as Record<string, any>[];
        const results: Array<Record<string, any> | null | Error> = new Array(refs.length);
        const chunks = chunkByMaxSize(refs, maxSize);
        let offset = 0;
        return fakePromise(
          handleMaybePromise(
            () =>
              iterateAsync(chunks, chunk => {
                const chunkOffset = offset;
                offset += chunk.length;
                const httpChunk = uniqueRepresentationsByKey(chunk, keyPaths);
                const infos = chunk
                  .map(r => infoByRef.get(r))
                  .filter((i): i is GraphQLResolveInfo => i != null);
                // Shared fieldName: reuse that info (OData $select matches the parent field).
                // Mixed fieldNames: clear fieldNodes so Hive does not project one field's
                // selection onto the whole batch HTTP. Type-level `selection:` still maps body.
                const agreed =
                  infos.find(
                    (i, _, all) => all.length > 0 && all.every(o => o.fieldName === i.fieldName),
                  ) ?? null;
                const chunkInfo: GraphQLResolveInfo =
                  agreed ?? (infos[0] ? { ...infos[0], fieldNodes: [] } : fallbackInfo);
                return handleMaybePromise(
                  () => resolve({ [MESH_CONNECT_ENTITY_BATCH]: httpChunk }, {}, context, chunkInfo),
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
        cache: false,
      },
    );
    return { loader, infoByRef };
  };

  const getBucket = (context: any, info: GraphQLResolveInfo): LoaderBucket => {
    const scope =
      context != null && typeof context === 'object'
        ? (context as object)
        : info.variableValues != null && typeof info.variableValues === 'object'
          ? (info.variableValues as object)
          : null;
    if (scope == null) {
      // No stable object scope: one-shot loader (still batches loads in this tick).
      return createBucket(context, info);
    }
    let bucket = loaders.get(scope);
    if (!bucket) {
      bucket = createBucket(context, info);
      loaders.set(scope, bucket);
    }
    return bucket;
  };

  return (reference, context, info) => {
    if (reference == null || typeof reference !== 'object') {
      return null;
    }
    const bucket = getBucket(context, info);
    bucket.infoByRef.set(reference as object, info);
    return bucket.loader.load(reference as Record<string, any>);
  };
}

export function readEntityBatchRepresentations(root: unknown): Record<string, any>[] | undefined {
  if (root == null || typeof root !== 'object') {
    return undefined;
  }
  const reps = (root as Record<symbol, unknown>)[MESH_CONNECT_ENTITY_BATCH];
  return Array.isArray(reps) ? (reps as Record<string, any>[]) : undefined;
}
