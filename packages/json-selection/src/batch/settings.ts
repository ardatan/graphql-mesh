import { GraphQLInputObjectType, GraphQLInt } from 'graphql';

/** Shared `$batch` settings (`@connect(batch:)` and future `@resolveTo` adoption). */
export type BatchSettings = {
  maxSize?: number | null;
};

/** Apollo Connectors / Mesh `BatchSettings` input (`maxSize` chunks per call). */
export const BatchSettingsInput = new GraphQLInputObjectType({
  name: 'BatchSettings',
  fields: {
    /** Max items per batch call; excess items become additional requests. */
    maxSize: { type: GraphQLInt },
  },
});

/**
 * Validate `batch.maxSize` when present. Returns an error message, or
 * `undefined` when valid / omitted.
 */
export function validateBatchMaxSize(maxSize: unknown): string | undefined {
  if (maxSize == null) {
    return undefined;
  }
  if (!Number.isInteger(maxSize) || (maxSize as number) < 1) {
    return 'batch.maxSize must be a positive integer';
  }
  return undefined;
}

/**
 * Split `items` into pages of `maxSize`. Omitted / non-positive `maxSize`
 * yields a single page (copy of `items`).
 */
export function chunkByMaxSize<T>(items: readonly T[], maxSize: number | undefined): T[][] {
  if (maxSize == null || maxSize < 1 || items.length <= maxSize) {
    return [items.slice()];
  }
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += maxSize) {
    out.push(items.slice(i, i + maxSize));
  }
  return out;
}
