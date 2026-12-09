import type { ProjectionWalkCtx } from './walkContext.js';

/** Shared empty path for the path-tracking pass root. */
export const ROOT_RESPONSE_PATH: ReadonlyArray<string | number> = [];

/**
 * Extend a response path when tracking is on. Returns `null` on the happy-path
 * pass so callers skip `[...path, key]` allocation.
 */
export function childResponsePath(
  ctx: ProjectionWalkCtx,
  path: ReadonlyArray<string | number> | null,
  key: string | number,
): ReadonlyArray<string | number> | null {
  if (!ctx.trackPaths || path == null) {
    return null;
  }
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
