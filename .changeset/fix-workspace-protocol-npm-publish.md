---
'@graphql-mesh/fusion-composition': patch
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/incontext-sdk-codegen': patch
'@graphql-mesh/string-interpolation': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/transport-common': patch
'@graphql-mesh/transport-connect': patch
'@graphql-mesh/transport-http': patch
'@graphql-mesh/transport-http-callback': patch
'@graphql-mesh/transport-ws': patch
'@graphql-mesh/utils': patch
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
'@graphql-tools/executor-graphql-ws': patch
'@graphql-tools/executor-http': patch
'@graphql-tools/federation': patch
'@graphql-tools/stitch': patch
'@graphql-tools/stitching-directives': patch
'@graphql-tools/wrap': patch
---

Fix npm publish leaking Yarn `workspace:` dependency ranges.

The Mesh v2 stable release published tarballs whose `package.json` still
contained `workspace:*` for internal packages (for example
`@graphql-mesh/fusion-runtime`, `@graphql-tools/federation`,
`@graphql-tools/stitch`, and `@graphql-tools/delegate`). Consumers outside
this monorepo cannot resolve those ranges, so installs fail with errors like
`Workspace not found`.

Root cause: bob copies dependency ranges into `dist/package.json` unchanged,
and `changeset publish` uses `npm publish` rather than `yarn npm publish`, so
Yarn never rewrites `workspace:` before upload. This patch republishes the
affected packages with concrete semver ranges and adds a pre-publish rewrite
plus pack guard so the next CI release cannot leak `workspace:` again.
