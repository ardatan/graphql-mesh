---
"@graphql-mesh/hive-external-composition": minor
---

Add @graphql-mesh/hive-external-composition for Hive Console external composition

### Why
Hive Console's default composition rejects Federation @link versions and Connectors directives emitted by Mesh (such as connect/v0.4 and federation/v2.14). Running external composition through Mesh lets Hive compose Connectors, Mesh transport subgraphs, and standard Federation subgraphs with the same output as mesh compose.

### What changed
Adds @graphql-mesh/hive-external-composition and a matching multi-arch Docker image published to the project's GHCR namespace as mesh-hive-external-composition.

### Migration
Run the container with a shared secret and register https://<your-host>/compose plus the secret under Hive Console Settings -> External Composition.
