---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/fusion-runtime": major
"@graphql-mesh/json-selection": patch
"@graphql-mesh/subgraph": minor
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/utils": minor
"@graphql-tools/stitch": minor
"@omnigraph/json-schema": minor
---

Move @pubsubOperation and @pubsubPublish to the published pubsub/v0.1 directive family

### Why
PubSub directives lived under core/v0.1, which mixed transport lifecycle concerns with event wiring. A dedicated https://specs.graphql-mesh.dev/pubsub/v0.1 family, optional JSONSelection payloads, and gateway key injection make event-driven Federated subscriptions consistent with the stitch backbone.

### What changed
- @pubsubOperation and @pubsubPublish move from core/v0.1 to pubsub/v0.1 with no backward compatibility for core/v0.1 pubsub imports. Mesh utils export MESH_PUBSUB_DIRECTIVES / MESH_PUBSUB_SPEC_URL and reject importing those directives from core/v0.1.
- Both directives take required pubsubTopic: String! and optional selection: String (and optional subgraph). Shared applyPubSubSelection / toPubSubTopicKey live in @graphql-mesh/json-selection. pubsubTopic on publish is interpolated (subscribe already was).
- Gateway @pubsubPublish injects discoverable entity key fields into the mutation selection when the client omitted them, publishes a key stub (or an explicit selection), then strips injected aliases from the client response. Subscribe hydration fills the rest.
- A synchronous throw from pubsub.publish during @pubsubPublish is ignored the same way a rejected promise is: the mutation result is returned as is.
- withFilter treats a synchronous throw from the filter function as a skipped event (same as a rejected promise or non-true result).

### Migration
```graphql
# Before
extend schema @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@pubsubOperation", "@pubsubPublish"])

# After
extend schema @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation", "@pubsubPublish"])
```

```graphql
type Mutation {
  updatePost(id: ID!, title: String!): Post
    @pubsubPublish(pubsubTopic: "post:{$args.id}", selection: "{ id }")
}
```

@graphql-mesh/fusion-runtime takes a major bump for this family cutover.
