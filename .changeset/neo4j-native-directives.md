---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/neo4j": patch
"@graphql-mesh/transport-neo4j": minor
"@omnigraph/neo4j": minor
---

Neo4j subgraphs keep @neo4j/graphql directives with Mesh subgraph: ownership

### Why
Neo4j authors already know @node / @relationship / @cypher. Mesh should stamp subgraph ownership on those directives instead of inventing parallel Mesh-only source directives for DB identity.

### What changed
- Loader (@omnigraph/neo4j): optional typeDefs; stamps subgraph: when missing.
- Transport: subgraph-scoped model extract; strips Mesh-only args before @neo4j/graphql; closes only self-created drivers on dispose.
- Composition understands Neo4j directive ownership. Rename / naming-convention keep DB identity via @node(labels:) / @plural(value:) / @alias(property:).

### Migration
```graphql
type Movie @node(labels: ["Movie"], subgraph: "movies") {
  title: String!
}
```

Regenerate composed SDL after upgrading if you previously relied on Mesh @source / @meshSource for Neo4j identity.
