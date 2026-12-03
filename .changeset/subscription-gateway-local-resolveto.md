---
'@graphql-tools/stitch': patch
---

Execute nested gateway-local `@resolveTo` and `Island` hops on subscription event payloads after missing-field entity hydration, including fields added via `extend type` definitions, merged payload types, batched joins, lists, aliases, and abstract selections.
