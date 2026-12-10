import type { ProjectionWalkCtx } from './walkContext.js';

/** Shared empty path for the projection walk root. */
export const ROOT_RESPONSE_PATH: ReadonlyArray<string | number> = [];

/**
 * Extend a response path. Always allocates when `path` is non-null so
 * `resolveType` / `isTypeOf` and function-field caches see the real path on
 * the first pass. {@link ProjectionWalkCtx.trackPaths} only gates whether
 * projection errors are pushed (vs retry).
 */
export function childResponsePath(
  ctx: ProjectionWalkCtx,
  path: ReadonlyArray<string | number> | null,
  key: string | number,
): ReadonlyArray<string | number> | null {
  if (path == null) {
    return null;
  }
  // `ctx` kept for call-site uniformity / future path policy.
  void ctx;
  return [...path, key];
}

/**
 * Mark that this walk needs a second pass with paths (non-null miss or any
 * projection error that must carry a response path). No-op when already tracking.
 */
export function noteMissedNonNullField(ctx: ProjectionWalkCtx): void {
  if (!ctx.trackPaths) {
    ctx.missedNonNullField = true;
  }
}

/** Stable map key for a response path (function-field memo / retries). */
export function responsePathCacheKey(
  path: ReadonlyArray<string | number> | null,
  fallbackKey: string,
): string {
  if (path == null || path.length === 0) {
    return fallbackKey;
  }
  return path.join('\0');
}
