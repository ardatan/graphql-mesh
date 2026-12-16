---
'@graphql-mesh/plugin-rate-limit': patch
---

Rate-limit identifier and message templates now resolve `$this` to the parent object of a nested field. Root fields still use the operation root value.
