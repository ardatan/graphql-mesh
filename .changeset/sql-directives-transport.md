---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/mysql": minor
"@graphql-mesh/transport-sql": minor
"@omnigraph/sql": minor
---

SQL subgraph stack with @sql and transport kind sql

### Why
SQL access needed one hand-writable field directive and one transport kind covering reads and writes, matching other Mesh protocol stacks.

### What changed
Adds @omnigraph/sql and @graphql-mesh/transport-sql with @sql (kind ROW | ROWS | CONNECTION | COUNT | INSERT | UPDATE | DELETE) and transport kind: "sql". Relations use the same @sql with $this binders in where. MySQL handler aligns with the new stack.

### Migration
```graphql
type Query {
  user(id: ID!): User
    @sql(kind: ROW, table: "users", where: { id: "$args.id" })
}
```

Point Compose at the SQL loader and regenerate composed SDL.
