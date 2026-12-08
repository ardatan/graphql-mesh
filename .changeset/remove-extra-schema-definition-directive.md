---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/fusion-runtime": minor
"@graphql-mesh/transport-neo4j": minor
"@graphql-mesh/utils": minor
---

Remove @extraSchemaDefinitionDirective and _DirectiveExtensions from Mesh composition

### Why
Parking SCHEMA-level directives on Query @extraSchemaDefinitionDirective polluted printed subgraph SDL and required lift/restore machinery around Federation composition.

### What changed
Mesh composition collects defined/linked SCHEMA directives per subgraph into an in-memory map before Federation composition, then stamps them directly onto the supergraph schema node. Runtime restoreExtraDirectives is removed. Neo4j transport and utils drop the related helper surface.

### Migration
Regenerate mesh-compose --subgraph / --subgraph-all output. Remove any hand dependencies on @extraSchemaDefinitionDirective or _DirectiveExtensions in authored SDL.
