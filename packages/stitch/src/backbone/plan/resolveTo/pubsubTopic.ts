import type { PubSubDirectiveArgs } from '@graphql-mesh/json-selection';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ResolveToPlanConfig } from './config.js';

/** Topic transport args shared by `@resolveTo(pubsubTopic: …)` and `@pubsubOperation` (not the Subscription hop itself). */
export type PubSubTopicConfig = PubSubDirectiveArgs & {
  filterBy?: string;
  result?: string;
};

type PubSubTopicDirectiveArgs = PubSubDirectiveArgs & {
  filterBy?: string;
  result?: string;
};

/**
 * Read the pubsub topic transport config for a Subscription hop from
 * `@resolveTo(pubsubTopic:)` (gateway-level, does not require the Fetch source
 * trio `sourceName` / `sourceTypeName` / `sourceFieldName`) or, when absent,
 * from the subgraph-level `@pubsubOperation(pubsubTopic:)`.
 */
export function readPubSubTopicConfig(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
): PubSubTopicConfig | undefined {
  if (field == null) {
    return undefined;
  }
  const dirs = getDirectiveExtensions<{
    resolveTo: ResolveToPlanConfig & PubSubTopicDirectiveArgs;
    pubsubOperation: PubSubTopicDirectiveArgs;
  }>(field as any);
  const first = [dirs?.resolveTo?.[0], dirs?.pubsubOperation?.[0]].find(d => d?.pubsubTopic);
  if (!first?.pubsubTopic) {
    return undefined;
  }
  return {
    pubsubTopic: first.pubsubTopic,
    filterBy: first.filterBy,
    result: first.result,
    selection: first.selection,
  };
}
