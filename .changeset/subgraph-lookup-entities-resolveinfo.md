---
"@graphql-mesh/subgraph": patch
---

`@lookup` resolveReference now builds a Query-field-shaped ResolveInfo for the lookup field (including the entity fragment selection) instead of forwarding the `_entities` info. Transport / wrapSchema resolvers can therefore delegate the encapsulated lookup field under Hive Gateway 3.1+ `serveSubgraph` without emptying the operation in finalizeGatewayRequest.
