---
"@graphql-mesh/utils": minor
---

Upgrade `js-yaml` to v5 (`^5.2.3`). `!include` and `!includes` still load nested YAML. js-yaml 5 dropped the load `onWarning` callback, so those warnings are no longer forwarded to the logger.
