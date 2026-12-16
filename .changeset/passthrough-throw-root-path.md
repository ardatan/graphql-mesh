---
'@graphql-tools/stitch': patch
---

Single-subgraph passthrough execute now locates thrown hop errors (for example `GATEWAY_TIMEOUT` from upstream timeout / retry / demand-control) at each root field `errors[].path`, and nulls those fields in `data`. Lean schedule remapping does not run on the passthrough shortcut; the catch now matches classic root Fetch throw failure.
