---
'@graphql-tools/stitch': patch
---

Stitch no longer re-coerces variables when `info.variableValues` is already present. Wire values for subgraph hops come from `context.params.variables` when that map exists, otherwise from GraphQL 17 sources or GraphQL 16 serialize-back. Callers without `info` keep the raw request map and coerce each variable once on first read through plan-compiled per-variable coercers (default, non-null, scalar/enum/input parse). Defaults live only in those coercers; unused variables are not coerced. A coercion failure for a variable that was read stays a request error with HTTP 400. Delegate and Island hops bind plan-stamped variable names and receive raw wire values. When a query is only root Fetch(es) to one transform-free subschema and gateway projection would be identity, the direct executor may forward the client document and used wire variables to that subgraph without hop bind, projection, or publish.
