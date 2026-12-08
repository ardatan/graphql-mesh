---
'@graphql-tools/stitch': patch
'@graphql-mesh/fusion-runtime': patch
---

Restore Mesh v1 behavior where `@resolveTo` on an interface field applies to implementing type fields that declare the same field without repeating the directive.

When the stitch backbone plans a local field on a concrete type with no `@resolveTo`, it falls back to the same field on implemented interfaces. Mesh runtime also lifts interface `@resolveTo` / `@additionalField` from composed subgraph SDL the same way as object fields.

Migration: none needed. Behavior restored.
