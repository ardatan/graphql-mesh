---
"@graphql-mesh/compose-cli": minor
"@graphql-mesh/fusion-composition": minor
---

Mesh Compose: --subgraph-all, routingUrl, and unified validation

### Why
Schema registries need one SDL file per subgraph without reloading sources repeatedly. Gateways often need a join graph URL that differs from the upstream @transport(location:). Compose and Hive external composition should run the same validation.

### What changed
- --subgraph-all loads the config once and writes one <subgraph name>.graphql file per subgraph into --output. Requires --output; cannot combine with --subgraph.
- subgraphs[].routingUrl writes @join__graph(url:) while @transport(location:) stays the upstream API endpoint.
- validateAnnotatedSubgraphs and validateSupergraphSdl are exported from @graphql-mesh/fusion-composition and called inside composeAnnotatedSubgraphs. compose-cli re-exports validateSupergraphSdl and re-runs it after compose. SCHEMA directives Mesh collects before Federation composition are validated and stamped back onto the supergraph schema node.

### Migration
```bash
# Before: one compose invocation per subgraph
mesh-compose --subgraph users -o users.graphql
mesh-compose --subgraph posts -o posts.graphql

# After
mesh-compose --subgraph-all -o ./subgraphs
```

```yaml
# mesh.config.ts / compose config
subgraphs:
  - name: users
    routingUrl: http://users-subgraph:4001/graphql
```
