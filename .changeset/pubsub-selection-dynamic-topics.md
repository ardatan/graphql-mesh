---
'@graphql-mesh/utils': minor
'@omnigraph/json-schema': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-tools/stitch': patch
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/subgraph': patch
'@graphql-mesh/json-selection': patch
---

Add optional JSONSelection `selection` on `@pubsubPublish` / `@pubsubOperation`, interpolate `pubsubTopic` on publish (subscribe already did), and require `pubsubTopic: String!` in the pubsub spec.

### What changed

- Spec `pubsub/v0.1`: both directives take required `pubsubTopic: String!` and optional `selection: String` (and optional `subgraph`).
- Shared `PubSubDirectiveArgs` / `PubSubOperationDirectiveArgs` and `applyPubSubSelection` / `toPubSubTopicKey` live in `@graphql-mesh/json-selection` and are imported by utils / subgraph / stitch / connect / Mesh runtime.
- Mesh utils export `variableValuesForGetArgumentValues` for the shared GraphQL 16/17 `getArgumentValues` shaping used by root-field arg collection and Mesh runtime publish (GQL16 stays a flat map).
- `@pubsubPublish`: after the field resolves, optional `selection` shapes the bus payload; `pubsubTopic` is interpolated with Mesh string templates (`{$args}`, `{$context}`, `{$env}`, `{$request.headers}`, `??` / `?!`). The GraphQL response still returns the original field value.
- `@pubsubOperation`: optional `selection` maps the bus payload to the field value (wins over legacy `result` when both are set). Topic interpolation is unchanged.
- Runtime paths: Mesh utils `getResolverForPubSubOperation`, subgraph `wirePubSubDirectives`, Mesh runtime publish wrap, Connect transport, and stitch Subscription hops.
- JSON Schema loader stamps `selection` and non-null `pubsubTopic` on the pubsub directives.

### Migration

Omit `selection` and use a plain `pubsubTopic` string to keep the previous payload behavior. Spec SDL now marks `pubsubTopic` as `String!`: add `pubsubTopic` to any `@pubsubOperation` / `@pubsubPublish` usage that omitted it (empty or missing topics were already rejected by Mesh directive validation).

```graphql
# Before: fixed topic, raw field value on the bus
createProduct(name: String!): Product!
  @pubsubPublish(pubsubTopic: "new_product")

productUpdated(id: ID!): Product!
  @pubsubOperation(pubsubTopic: "product_updated")

# After: optional topic interpolation + payload shaping
updateProduct(id: ID!, name: String!): Product!
  @pubsubPublish(
    pubsubTopic: "product_updated.{$args.id}"
    selection: "{ id, title: name }"
  )

productUpdated(id: ID!): ProductPayload!
  @pubsubOperation(
    pubsubTopic: "product_updated.{$args.id}"
    selection: "{ id, title }"
  )
```
