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
# Before (gateway): client selects only name; bus got { name } (or incomplete selection)
mutation { updateProduct(name: "Gadget") { name } }
# bus: { name: "Gadget" }

# After (gateway, Product @key(fields: "id")): bus is a key stub; client response unchanged
mutation { updateProduct(name: "Gadget") { name } }
# client: { updateProduct: { name: "Gadget" } }
# bus: { id: "7" }
# subscription hydrateEventPayload fills name / other fields
```

Non-keyed return types keep the previous full field value when `selection` is omitted. Prefer keys on the bus and hydrate on subscribe for federated / stitched graphs; use explicit `selection` when the bus must carry non-key leaves without hydration.
