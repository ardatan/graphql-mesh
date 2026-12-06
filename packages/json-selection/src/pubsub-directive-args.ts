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
