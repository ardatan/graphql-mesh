/**
 * Args shared by Mesh `@pubsubOperation` and `@pubsubPublish`
 * (required `pubsubTopic`, optional `subgraph`, optional JSONSelection `selection`).
 * Legacy `filterBy` / `result` stay on the operation helpers that still read them.
 */
export type PubSubDirectiveArgs = {
  pubsubTopic: string;
  subgraph?: string;
  selection?: string;
};

/**
 * Normalize an interpolated pubsub topic into a string Map key.
 * Whole-string `{$request.headers.*}` returns a value list; join like embeds.
 */
export function toPubSubTopicKey(topic: unknown): string {
  if (typeof topic === 'string') {
    return topic;
  }
  if (Array.isArray(topic)) {
    return topic.join(', ');
  }
  if (topic == null) {
    return '';
  }
  if (typeof topic === 'object') {
    return JSON.stringify(topic);
  }
  return String(topic);
}
