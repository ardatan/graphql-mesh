---
'@graphql-tools/stitch': patch
---

Fix Mesh stitch backbone raw-hop variables for Upload-like scalars on GraphQL 17.

GraphQL 17 `sources[].value` wire is still preferred for enum names and JSON, but when that wire value is a non-plain runtime object (graphql-upload `Upload`, `File`, `Promise`) hops fall back to the coerced `parseValue` result again so multipart / FormData forwarding keeps working.

### Migration

None needed.
