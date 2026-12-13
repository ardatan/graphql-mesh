---
'@graphql-tools/stitch': patch
---

Stitch no longer re-coerces variables when `info.variableValues` is already present. Wire values for subgraph hops come from `context.params.variables` when that map exists, otherwise from GraphQL 17 sources or GraphQL 16 serialize-back. Callers without `info` still coerce raw request variables once, and a coercion failure stays a request error with HTTP 400. Delegate and Island hops receive those raw wire values.
