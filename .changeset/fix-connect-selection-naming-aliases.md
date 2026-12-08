---
'@graphql-mesh/fusion-composition': patch
---

Keep upstream paths in Connect `@connect(selection:)` when naming-convention (or rename) changes GraphQL field names.

Previously Mesh rewrote both sides of selection picks (`author_id` became bare `authorId`), so Connect looked up camelCase keys that do not exist in upstream JSON. Selection now aliases the public name to the physical path (`authorId: author_id`), matching `@sql(selection:)` behavior, including nested picks and existing aliases. `$args` / `$this` binders are unchanged.
