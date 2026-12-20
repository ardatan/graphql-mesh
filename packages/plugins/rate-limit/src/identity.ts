import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { defaultIdentify } from './interpolation.js';
import type { RateLimitDirectiveArgs } from './options.js';

/**
 * Resolve the bucket identity for a field check.
 * Precedence matches Hive Gateway / Envelop configByField: identifier template, then
 * identifyFn, then default viewer identity (with optional identityArgs).
 * An explicit identifier or identifyFn is the complete key (identityArgs cleared).
 */
export function resolveBucketIdentity(
  options: RateLimitDirectiveArgs,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): { identifier: string; identityArgs: readonly string[] | undefined } {
  if (options.identifier != null) {
    return {
      identifier: String(stringInterpolator.parse(options.identifier, interpolatorData) ?? ''),
      identityArgs: [],
    };
  }
  if (options.identifyFn) {
    return {
      identifier: String(options.identifyFn(context, fieldArgs)),
      identityArgs: [],
    };
  }
  return {
    identifier: String(defaultIdentify(context)),
    identityArgs: options.identityArgs,
  };
}
