import type { GraphQLSchema } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';

/** Read `extensions.stitchingInfo` from a stitched schema (undefined if absent). */
export function getStitchingInfo<TContext extends Record<string, any> = Record<string, any>>(
  schema: GraphQLSchema,
): StitchingInfo<TContext> | undefined {
  return schema.extensions?.stitchingInfo as StitchingInfo<TContext> | undefined;
}
