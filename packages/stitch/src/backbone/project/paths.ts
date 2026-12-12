import type { ProjectionWalkCtx } from './walkContext.js';

/** Shared empty path for the projection walk root. */
export const ROOT_RESPONSE_PATH: ReadonlyArray<string | number> = [];

/**
 * Extend a response path. Returns null when `path` is null (wire first pass
 * skips path arrays; see projectData). Allocates a new array when extending a
 * real path so error locations and function-field caches stay site-local.
 * {@link ProjectionWalkCtx.trackPaths} gates whether projection errors are
 * pushed (vs retry with a second pass).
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

/**
 * Ask for a path-tracking re-project. Used when a user callback would otherwise
 * see an undefined `info.path`. No-op once paths are already tracked.
 */
export function noteNeedsPathPass(ctx: ProjectionWalkCtx): void {
  if (!ctx.trackPaths) {
    ctx.needsPathPass = true;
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
