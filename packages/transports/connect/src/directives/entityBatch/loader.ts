import DataLoader from 'dataloader';
import type { DocumentNode, GraphQLResolveInfo, OperationDefinitionNode } from 'graphql';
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

function operationKey(info: GraphQLResolveInfo): object {
  const op = info.operation as OperationDefinitionNode | undefined;
  if (op && typeof op === 'object') {
    return op;
  }
  const doc = (info as GraphQLResolveInfo & { document?: DocumentNode }).document;
  if (doc && typeof doc === 'object') {
    return doc;
  }
  // Last resort: new object each call (no same-tick coalesce without operation AST).
  return Object.create(null);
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
  const loaders = new WeakMap<object, LoaderBucket>();

  const getBucket = (context: any, info: GraphQLResolveInfo): LoaderBucket => {
    // Prefer GraphQL context; without it, scope by operation AST so loaders do not
    // leak across executes (frozen singleton would pin the first execute's info).
    const ctxKey = context != null && typeof context === 'object' ? context : operationKey(info);
    let bucket = loaders.get(ctxKey);
    if (!bucket) {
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
                  // Prefer the first ref's own info from this chunk (not a closed-over create-time info).
                  const chunkInfo = chunk.map(r => infoByRef.get(r)).find(i => i != null) ?? info;
                  return handleMaybePromise(
                    () =>
                      resolve({ [MESH_CONNECT_ENTITY_BATCH]: httpChunk }, {}, context, chunkInfo),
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
      bucket = { loader, infoByRef };
      loaders.set(ctxKey, bucket);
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
