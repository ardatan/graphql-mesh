---
"@graphql-mesh/incontext-sdk-codegen": patch
---

Drop Hive Gateway yarn patches now that upstream releases include the fixes

### Why
Mesh was pinning patched copies of @graphql-mesh/fusion-runtime, @graphql-hive/gateway-runtime, and @graphql-mesh/transport-http-callback while Hive Gateway fixes were in flight. Those packages are published; the patches are no longer needed.

### What changed
- Resolve @graphql-mesh/fusion-runtime, @graphql-hive/gateway-runtime, and @graphql-mesh/transport-http-callback via published npm (no .yarn/patches for those).
- Pin @graphql-hive/gateway to 2.15.12 (examples/e2e caret ranges bumped to ^2.15.12).

### Migration
Remove any local yarn resolutions that pointed at the old Mesh patches for those packages and install from npm.
