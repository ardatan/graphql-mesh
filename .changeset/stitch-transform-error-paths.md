---
'@graphql-tools/stitch': patch
---

Report a transform error at the field that failed, not at the parent that became null

When a subschema has transforms, Stitching put the error path on the parent that became `null`. `{ store { name orders { id } } }` with `Store.orders` failing used path `store` instead of `store.orders`. `{ feed { id product { id reviews { id } } } }` with `Product.reviews` failing used `feed.0.product` instead of `feed.0.product.reviews`. The message, extensions, and data stay the same. The full path is also kept when a client alias was remapped.
