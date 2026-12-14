import type { PubSubOperationDirectiveArgs } from '@graphql-mesh/json-selection';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ResolveToPlanConfig } from './config.js';

/**
 * Read the pubsub topic transport config for a Subscription node from
 * `@resolveTo(pubsubTopic:)` (gateway-level, does not require the Fetch source
 * trio `sourceName` / `sourceTypeName` / `sourceFieldName`) or, when absent,
 * from the subgraph-level `@pubsubOperation(pubsubTopic:)`.
 */
export function readPubSubTopicConfig(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
): PubSubOperationDirectiveArgs | undefined {
  if (field == null) {
    return undefined;
  }
  const dirs = getDirectiveExtensions<{
    resolveTo: ResolveToPlanConfig & PubSubOperationDirectiveArgs;
    pubsubOperation: PubSubOperationDirectiveArgs;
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
