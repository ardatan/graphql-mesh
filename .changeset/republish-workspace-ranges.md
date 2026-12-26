---
'@graphql-mesh/fusion-composition': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/transport-common': patch
'@graphql-mesh/transport-http': patch
'@graphql-mesh/transport-http-callback': patch
'@graphql-mesh/transport-ws': patch
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitching-directives': patch
'@graphql-tools/wrap': patch
---

Republish without `workspace:` dependency ranges

The previous version was published with Yarn `workspace:` ranges in its `package.json`. Installs
failed with `Workspace not found`, including installs of packages that depend on it, such as
`@graphql-tools/stitch`.
