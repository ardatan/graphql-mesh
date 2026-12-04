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

Run the npm CLI directly:

```sh
SECRET="your-shared-secret" npx --package=@graphql-mesh/hive-external-composition mesh-hive-external-composition
```

Or use the portable Fetch API handler (`createExternalCompositionHandler`, built on `fets`, `@whatwg-node/server`, and WebCrypto) on Cloudflare Workers, Bun, Deno, Azure Functions, Google Cloud Functions, or Node.js:

```ts
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition';

const handler = createExternalCompositionHandler({
  secret: process.env.SECRET!,
});
```
