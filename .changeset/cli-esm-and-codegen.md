---
"@graphql-mesh/cli": patch
---

Mesh CLI binaries are ESM-first and avoid duplicate schema types in generated artifacts

### Why
compose-cli already shipped ESM binaries while mesh / gql-mesh / graphql-mesh still pointed at a CJS entry. Codegen typescript-operations v7 re-emits schema types used by operations, which duplicated enums and inputs in Mesh artifacts.

### What changed
- mesh, gql-mesh, and graphql-mesh binaries use dist/esm/bin.js. open usage in serveMesh follows the v11 { app: { name } } option format.
- Generated artifacts no longer emit schema enums and input types twice when operations reference them.

### Migration
No config change for typical yarn mesh / npx graphql-mesh usage. Regenerate SDK/serve artifacts after upgrading if you commit generated files.
