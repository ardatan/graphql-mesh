import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ResolveToPlanConfig } from './config.js';

export type PubSubResolveToConfig = {
  pubsubTopic: string;
  filterBy?: string;
  result?: string;
};

/**
 * `@resolveTo(pubsubTopic:)` — subscription subscribe hop.
 * Does not require the Fetch source trio (`sourceName` / `sourceTypeName` /
 * `sourceFieldName`).
 */
export function readPubSubResolveToConfig(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
): PubSubResolveToConfig | undefined {
  if (field == null) {
    return undefined;
  }
  const dirs = getDirectiveExtensions<{
    resolveTo: ResolveToPlanConfig & { pubsubTopic?: string; filterBy?: string };
  }>(field as any);
  const first = dirs?.resolveTo?.[0];
  if (!first?.pubsubTopic) {
    return undefined;
  }
  return {
    pubsubTopic: first.pubsubTopic,
    filterBy: first.filterBy,
    result: first.result,
  };
}
