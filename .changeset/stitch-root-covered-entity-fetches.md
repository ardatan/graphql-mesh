---
'@graphql-tools/stitch': patch
---

Do not load an entity from a subgraph a second time when a root field of the same query already
returned everything the second request would ask that subgraph for.

For example, `{ cart { items { variant { sku } } } }` can get `cart.items.variant.id` from the carts
subgraph and `sku` from the catalog subgraph. Mesh used to also send the cart items back to the carts
subgraph to read `variant.id` again. Now it goes straight to the catalog subgraph.

This also removes some false `SATISFIABILITY_ERROR` responses. They happened when a nested object was
`null` and the repeated request had no key to load it with.
