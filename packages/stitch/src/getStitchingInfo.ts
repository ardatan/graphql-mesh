import type { GraphQLSchema } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';

/**
 * Read `schema.extensions.stitchingInfo` without an ad-hoc cast at each call site.
 * Returns `undefined` when the schema is not a stitched gateway schema.
 */
export function getStitchingInfo<TContext extends Record<string, any> = Record<string, any>>(
  schema: GraphQLSchema,
): StitchingInfo<TContext> | undefined {
  return schema.extensions?.stitchingInfo as StitchingInfo<TContext> | undefined;
}
