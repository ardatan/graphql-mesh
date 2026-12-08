---
"@graphql-mesh/config": patch
"@graphql-mesh/json-schema": patch
"@graphql-mesh/merger-bare": patch
"@graphql-mesh/merger-stitching": patch
"@graphql-mesh/openapi": patch
"@graphql-mesh/raml": patch
"@graphql-mesh/runtime": patch
"@graphql-mesh/subgraph": patch
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/types": patch
"@graphql-mesh/utils": patch
"@omnigraph/json-schema": patch
"@omnigraph/openapi": patch
"@omnigraph/raml": patch
---

Connect processDirectives no longer installs classic subscribers for @pubsubOperation

### Why
@pubsubOperation is planned as a stitch Subscription hop via context.pubsub. Keeping classic subscribe/resolve installation inside Connect duplicated that path and forced a @graphql-hive/pubsub dependency on the Connect transport.

### What changed
- Connect processDirectives no longer installs classic subscribe / resolve for @pubsubOperation, and ProcessDirectiveArgs no longer accepts pubsub.
- The Connect transport no longer depends on @graphql-hive/pubsub.
- Mesh v0 subscriptions reach the stitch planner through the stitching merger's schema-bound executor. Single-source bare merging switches to stitching when a source or additional type definitions declare a pubsub subscription.
- OpenAPI, JSON Schema, and RAML handlers no longer install classic subscribers. Loaders still stamp pubsub directives for composition.

### Migration
```ts
// Before: Connect processDirectives({ pubsub, ... }) wired classic subscribers
// After: provide Mesh PubSub on the request context; stitch plans the hop
context.pubsub // required for @pubsubOperation / @resolveTo(pubsubTopic:)
```

Query and Mutation execution, custom subscription resolvers, event errors, aliases, and iterator cancellation retain their behavior.
