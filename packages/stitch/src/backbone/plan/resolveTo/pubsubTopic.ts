import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ResolveToPlanConfig } from './config.js';

/** Transport args from `@resolveTo(pubsubTopic: …)` (not the Subscription hop itself). */
export type ResolveToPubSubTopicConfig = {
  pubsubTopic: string;
  filterBy?: string;
  result?: string;
};

/**
 * Read `@resolveTo(pubsubTopic:)` transport config for a Subscription hop.
 * Does not require the Fetch source trio (`sourceName` / `sourceTypeName` /
 * `sourceFieldName`).
 */
export function readResolveToPubSubTopicConfig(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
): ResolveToPubSubTopicConfig | undefined {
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
