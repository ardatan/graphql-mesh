---
'@graphql-mesh/utils': minor
'@omnigraph/json-schema': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-tools/stitch': patch
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/subgraph': patch
---

Add optional JSONSelection `selection` on `@pubsubPublish` / `@pubsubOperation`, and interpolate `pubsubTopic` on publish (subscribe already did).

### What changed

- Spec `pubsub/v0.1`: both directives accept optional `selection: String`.
- `@pubsubPublish`: after the field resolves, optional `selection` shapes the bus payload; `pubsubTopic` is interpolated with Mesh string templates (`{$args}`, `{$context}`, `{$env}`, `{$request.headers}`, `??` / `?!`). The GraphQL response still returns the original field value.
- `@pubsubOperation`: optional `selection` maps the bus payload to the field value (wins over legacy `result` when both are set). Topic interpolation is unchanged.
- Runtime paths: Mesh utils `getResolverForPubSubOperation`, subgraph `wirePubSubDirectives`, Mesh runtime publish wrap, Connect transport, and stitch Subscription hops.
- JSON Schema loader stamps `selection` on `@pubsubOperation` and exports `@pubsubPublish` with the same args.

### Migration

No breaking changes. Plain topic strings and omitted `selection` keep working.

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
