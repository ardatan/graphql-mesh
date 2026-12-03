---
'@graphql-mesh/cli': patch
---

Switch `mesh`, `gql-mesh`, and `graphql-mesh` CLI binaries to the ESM entrypoint (`dist/esm/bin.js`) matching `@graphql-mesh/compose-cli`, and update `open` usage in `serveMesh` to the v11 `{ app: { name } }` option format.
