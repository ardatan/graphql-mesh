---
'@graphql-tools/stitch': patch
---

Remap lean schedule merge errors onto concrete gateway paths so `errors[].path` and locations are preserved for transport timeouts, retries, and demand-control style failures. Field-level nulls stay in place instead of nulling the whole payload.
