import DataLoader from 'dataloader';
import { print, type GraphQLResolveInfo } from 'graphql';
import { chunkByMaxSize } from '@graphql-mesh/json-selection';
import { fakePromise, handleMaybePromise, iterateAsync } from '@whatwg-node/promise-helpers';
import { MESH_CONNECT_SKIP_ODATA_SELECT } from '../odataConnectProfile.js';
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
  idKeyPaths?: ReadonlySet<string>,
): Record<string, any>[] {
  if (!keyPaths.length) {
    return reps.slice();
  }
  const out: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (const rep of reps) {
    const key = entityBatchIdentityKey(rep, keyPaths, idKeyPaths);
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

/** Stable fingerprint of the parent field selection used for OData `$select`. */
export function entityBatchInfoSelectionKey(info: GraphQLResolveInfo): string {
  return `${info.fieldName}\0${info.fieldNodes.map(n => print(n)).join('\0')}`;
}

/**
 * Pick resolve info for a coalesced batch HTTP. Agreeing fieldName+selection keeps
 * that info (OData `$select` matches). Otherwise mark skip so key-only `$select`
 * cannot under-fetch the batch.
 */
export function pickEntityBatchChunkInfo(
  infos: readonly GraphQLResolveInfo[],
  fallbackInfo: GraphQLResolveInfo,
): GraphQLResolveInfo {
  if (!infos.length) {
    return fallbackInfo;
  }
  const first = infos[0]!;
  const firstKey = entityBatchInfoSelectionKey(first);
  if (infos.every(i => entityBatchInfoSelectionKey(i) === firstKey)) {
    return first;
  }
  return {
    ...first,
    fieldNodes: [],
    [MESH_CONNECT_SKIP_ODATA_SELECT]: true,
  } as GraphQLResolveInfo;
}

/**
 * Wrap a type-level Connect resolver so many `resolveReference` calls coalesce
 * into one HTTP with `$batch`, then rematch rows by key paths.
 */
export function createEntityBatchResolveReference(opts: {
  resolve: EntityBatchFieldResolveFn;
  keyPaths: readonly string[];
  /** Key paths whose GraphQL leaf type is `ID` (string/number rematch only there). */
  idKeyPaths?: ReadonlySet<string>;
  maxSize?: number;
}): EntityBatchResolveReferenceFn {
  const { resolve, keyPaths, idKeyPaths, maxSize } = opts;
  // Per-execution scope via `info.variableValues` (new object each execute).
  // Nest under context when both exist so a reused context cannot coalesce
  // concurrent executes that still have distinct variableValues objects.
  const loadersByContextThenVars = new WeakMap<object, WeakMap<object, LoaderBucket>>();
  const loadersByVarsOnly = new WeakMap<object, LoaderBucket>();
  const loadersByContextOnly = new WeakMap<object, LoaderBucket>();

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
                const httpChunk = uniqueRepresentationsByKey(chunk, keyPaths, idKeyPaths);
                const infos = chunk
                  .map(r => infoByRef.get(r))
                  .filter((i): i is GraphQLResolveInfo => i != null);
                const chunkInfo = pickEntityBatchChunkInfo(infos, fallbackInfo);
                return handleMaybePromise(
                  () => resolve({ [MESH_CONNECT_ENTITY_BATCH]: httpChunk }, {}, context, chunkInfo),
                  selected => {
                    const matched = rematchEntityBatchResults(
                      chunk,
                      selected,
                      keyPaths,
                      idKeyPaths,
                    );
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
    const vars =
      info.variableValues != null && typeof info.variableValues === 'object'
        ? (info.variableValues as object)
        : null;
    const ctx = context != null && typeof context === 'object' ? (context as object) : null;

    if (ctx != null && vars != null) {
      let byVars = loadersByContextThenVars.get(ctx);
      if (!byVars) {
        byVars = new WeakMap();
        loadersByContextThenVars.set(ctx, byVars);
      }
      let bucket = byVars.get(vars);
      if (!bucket) {
        bucket = createBucket(context, info);
        byVars.set(vars, bucket);
      }
      return bucket;
    }
    if (vars != null) {
      let bucket = loadersByVarsOnly.get(vars);
      if (!bucket) {
        bucket = createBucket(context, info);
        loadersByVarsOnly.set(vars, bucket);
      }
      return bucket;
    }
    if (ctx != null) {
      let bucket = loadersByContextOnly.get(ctx);
      if (!bucket) {
        bucket = createBucket(context, info);
        loadersByContextOnly.set(ctx, bucket);
      }
      return bucket;
    }
    return createBucket(context, info);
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
