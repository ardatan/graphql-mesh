---
"@graphql-mesh/utils": minor
---

Upgrade js-yaml to v5 in @graphql-mesh/utils

### Why
Stay current on js-yaml while keeping Mesh !include / !includes loading for nested YAML config.

### What changed
js-yaml is ^5.2.3. !include and !includes still load nested YAML. js-yaml 5 dropped the load onWarning callback, so those warnings are no longer forwarded to the logger.

### Migration
No API change for include tags. If you relied on onWarning forwarding from YAML loads through Mesh utils, handle warnings outside that path.
