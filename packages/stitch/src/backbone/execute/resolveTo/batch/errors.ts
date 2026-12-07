import { GraphQLError } from 'graphql';
import { relocatedError } from '@graphql-tools/utils';
import { errorPathSuffixUnder } from '../../../executeStitchPlan.js';

/**
 * Like harvestEmbeddedErrors, but always repaths GraphQLError leaves to the
 * mapped parent path (batch packed paths from the first parent are wrong for
 * later parents / shared keys).
 */
export function harvestBatchResolveToErrors(
  value: any,
  path: ReadonlyArray<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
  /** Consumed `@resolveTo(result:)` segments; strip before suffix fallback. */
  resultPathSegments?: readonly string[],
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    if (value instanceof GraphQLError) {
      // Keep the failing-field suffix (e.g. profile.name → name) under the
      // mapped parent path; do not collapse to only the nullable ancestor.
      const suffix = errorPathSuffixUnder(value.path, path, resultPathSegments);
      errors.push(relocatedError(value, [...path, ...suffix] as Array<string | number>));
    } else {
      errors.push(
        new GraphQLError(value.message, {
          originalError: value,
          path: path as ReadonlyArray<string | number>,
        }),
      );
    }
    return null;
  }
  if (typeof value === 'object') {
    // Stack-only cycle guard: shared records at different response positions
    // must each harvest their own errors (e.g. `[shared, shared]`).
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  try {
    if (Array.isArray(value)) {
      let out: any[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const next = harvestBatchResolveToErrors(
          value[i],
          [...path, i] as Array<string | number>,
          errors,
          seen,
          resultPathSegments,
        );
        if (next !== value[i]) {
          if (!out) {
            out = value.slice();
          }
          out[i] = next;
        }
      }
      return out ?? value;
    }
    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      let out: Record<string, any> | null = null;
      for (const key of Object.keys(value as object)) {
        const next = harvestBatchResolveToErrors(
          value[key],
          [...path, key] as Array<string | number>,
          errors,
          seen,
          resultPathSegments,
        );
        if (next !== value[key]) {
          if (!out) {
            out = Object.assign(Object.create(null), value) as Record<string, any>;
          }
          out[key] = next;
        }
      }
      return out ?? value;
    }
    return value;
  } finally {
    if (typeof value === 'object' && value != null) {
      seen.delete(value);
    }
  }
}
