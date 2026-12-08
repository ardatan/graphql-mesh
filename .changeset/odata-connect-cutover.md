---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/odata": minor
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/utils": patch
"@omnigraph/json-schema": patch
"@omnigraph/odata": minor
---

OData subgraphs emit Federation Connectors and run on transport-connect

### Why
OData had a separate transport-odata stack and Mesh-specific HTTP directives. Aligning OData with Connectors lets the same SDL run on Hive Gateway and Apollo Router, and removes the Mesh-only OData transport.

### What changed
- OData loaders emit @source / @connect / @key and run on @graphql-mesh/transport-connect (kind: "connect"). @graphql-mesh/transport-odata and Mesh OData HTTP directives (@entitySet*, @pluralNav, @boundFunction, @entityInfo, @abstractType, ...) are removed.
- @source sets Accept: application/json;odata.metadata=minimal. Hive appends $select / $expand from the GraphQL selection.
- Entity-set navigation uses /EntitySet/{$this.key}/Nav; nested-only uses {$this._odataId}/Nav.
- Entity-set-backed types keep resolvable @key plus type-level @connect(entity: true). Nested-only or ambiguous types may emit @key(resolvable: false) when there is no type-level entity @connect.
- finalizeConnectorsSupergraph attributes type-level @connect by source name before the first @join__type.
- OData /$batch coalescing merges every in-flight request AbortSignal through abortSignalAll so cancelling one client does not abort the shared batch while others still need responses.

### Migration
```graphql
# Before: Mesh OData directives + transport-odata
# After: Connectors on transport-connect
schema @transport(kind: "connect", ...)
```

Regenerate composed SDL after upgrading. Remove dependencies on @graphql-mesh/transport-odata.
