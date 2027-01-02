---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Load deferred fields of another subgraph in subscriptions

`subscription { touched { id ... @defer { price } } }` returned `price: null` when `price` came from another subgraph, and `subscription { touched { ... @defer { price } } }` failed. Both now send the first event payload and then the deferred fields, matching the same subscription without `@defer`. `@defer` stays on the gateway for subscriptions, including when a subgraph sets `defer: true`.
