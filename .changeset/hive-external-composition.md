---
'@graphql-mesh/hive-external-composition': minor
---

Add `@graphql-mesh/hive-external-composition` and a matching multi-arch Docker image (`ghcr.io/ardatan/mesh-hive-external-composition`) for running Hive Console external composition through GraphQL Mesh.

### Why

Hive Console's default composition rejects Federation `@link` versions and Connectors directives emitted by Mesh (such as `connect/v0.4` and `federation/v2.14`). Running external composition through Mesh lets Hive compose Connectors, Mesh transport subgraphs, and standard Federation subgraphs with the same output as `mesh compose`.

### Usage

Run the container with a shared secret and register `https://<your-host>/compose` plus the secret under Hive Console **Settings -> External Composition**:

```sh
docker run -p 3069:3069 -e SECRET="your-shared-secret" ghcr.io/ardatan/mesh-hive-external-composition:latest
```

Or run the npm package directly:

```sh
SECRET="your-shared-secret" npx mesh-hive-external-composition
```
