---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-runtime': patch
---

Gateway `@pubsubPublish` injects discoverable entity key fields into the mutation selection when the client omitted them, publishes a key stub (or an explicit `selection` over the materialized result), then strips injected aliases from the client response. Subscribe hydration on the stitch backbone fills the rest. When no keys can be discovered, omit `selection` still publishes the full field value.

### Behavior

- Key discovery uses stitch merge / Federation `@key` metadata on the unified graph (`entityResolutionMap` / `entityInfo`).
- Multi-key types publish the union of key selection sets.
- Abstract return types follow `__typename` (injected when needed for concrete key paths).
- Explicit `selection` still shapes the bus payload; simple selection source fields are injected alongside keys so gateway publishes stay complete when the client omitted them.

### Migration

No directive or pubsub spec change. Mesh v0 `getMesh` / Gateway consumers keep the same operations and topics.

```graphql
type Product @key(fields: "id") {
  id: ID!
  name: String!
  description: String
}

type Mutation {
  createProduct(name: String!): Product!
    @pubsubPublish(pubsubTopic: "product_added")
}

type Subscription {
  productAdded: Product!
    @pubsubOperation(pubsubTopic: "product_added")
}

# Before (gateway): client selects only name; bus had no id
mutation { createProduct(name: "Gadget") { name } }
# bus: { name: "Gadget" }

# After: runtime injects id for publish, strips it from the client response
mutation { createProduct(name: "Gadget") { name } }
# client: { createProduct: { name: "Gadget" } }
# bus: { id: "7" }
# subscription { productAdded { description } } hydrates description via entity resolution
```

Dynamic topics use field args on the topic string (`product_updated.{$args.id}`); `filterBy` is not required when each entity has its own topic.

Non-keyed return types keep the previous full field value when `selection` is omitted. Prefer keys on the bus and hydrate on subscribe for federated / stitched graphs; use explicit `selection` when the bus must carry non-key leaves without hydration.
