---
name: mesh-v2-serve-hive-gateway
description: >-
  Configure and run Hive Gateway (@graphql-hive/gateway) to serve a GraphQL Mesh supergraph from
  Hive Console CDN, Apollo GraphOS Uplink, or a local supergraph file, matching published subgraph
  URLs and Node/CLI or serverless transports. Use this skill when: (1) serving a Mesh supergraph on
  Hive Gateway, (2) wiring Hive CDN, Apollo GraphOS, or a local supergraph file as the source, (3)
  installing Mesh transport packages stamped in the supergraph, (4) debugging Hive Gateway startup
  or subgraph transport issues.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: serve with Hive Gateway

## Process

- [ ] Step 1: Collect supergraph source, runtime target, transports, and secrets
- [ ] Step 2: Install `@graphql-hive/gateway` plus required `@graphql-mesh/transport-*` packages
- [ ] Step 3: Align publish/compose URLs and Connect external composition when needed
- [ ] Step 4: Configure and start Hive Gateway for the chosen source
- [ ] Step 5: Follow [validation](references/validation.md); use
      [troubleshooting](references/troubleshooting.md) on failure

## Goal

Configure and start Hive Gateway (`@graphql-hive/gateway`) for a GraphQL Mesh supergraph from Hive
Console, Apollo GraphOS, or a local `supergraph.graphql` file, with matching subgraph URLs and
transports.

## Inputs to collect (ask for missing values instead of guessing)

- Supergraph source: `hive-console` | `apollo-graphos` | `local-file`
- Runtime target: `node-cli` | `serverless-bundled`
- Subgraphs list (kinds and URLs):
  - `graphql` or separate `serve-subgraph` peers: exact live GraphQL endpoint URL (must match the
    published URL or `routingUrl` in `mesh.config.ts`)
  - `connect-only` (`@connect` / `@source`): upstream REST URL comes from
    `@source(http: { baseURL })`
  - `non-connect-mesh` (`@sql`, `@protobuf__rpc`, `@mongo__*`, binary `@thrift__rpc`, Neo4j, SOAP):
    runs in-process in Hive Gateway via `@graphql-mesh/transport-*` using
    `@transport(location: ...)`
- Non-Connect Mesh transports stamped in the supergraph (`sql`, `protobuf`, `mongo`, `thrift`,
  `neo4j`, or `none`)
- If `hive-console`: `HIVE_CDN_ENDPOINT` and `HIVE_CDN_KEY` via environment variables (and whether
  Connectors are used)
- If `apollo-graphos`: `APOLLO_GRAPH_REF` (`<graph-id>@<variant>`) and `APOLLO_KEY` via environment
  variables
- If `local-file`: path to `supergraph.graphql` (or `mesh.config.ts` to compose it first)

## Ordered steps

1. Install `@graphql-hive/gateway` plus every `@graphql-mesh/transport-*` package stamped by the
   supergraph SDL (for example `@graphql-mesh/transport-sql`, `@graphql-mesh/transport-protobuf`,
   `@graphql-mesh/transport-connect` if needed).
2. Confirm subgraph publishing / URL alignment for the chosen source:
   - **Hive Console:** ensure subgraphs are published via `mesh-v2-publish-hive-console` (with
     `@composeDirective` and matching `directive` definitions for non-Connect Mesh subgraphs, and
     live GraphQL URLs as `--url` for GraphQL / Serve Subgraph peers). If any subgraph uses
     Connectors (`@source` / `@connect`), confirm external composition is registered first via
     `mesh-v2-hive-external-composition` (temporary workaround needed only until Hive Console
     supports Connectors natively; package and Docker image from PR #9972 are not released yet).
   - **Apollo GraphOS:** ensure subgraphs are published via `mesh-v2-publish-apollo-graphos` with
     `@composeDirective` and matching `directive` definitions on non-Connect Mesh subgraphs (or host
     them via Serve Subgraph and publish their live GraphQL URLs as `--routing-url`).
   - **Local file:** set `routingUrl` in `mesh.config.ts` for any running GraphQL or Serve Subgraph
     endpoints, then run:

```bash
pnpm exec mesh-compose -o supergraph.graphql
```

3. Create `gateway.config.ts` when needed (required for `serverless-bundled` explicit `transports`,
   or when configuring registry sources, plugins, or `webhooks: true` in code):
   - **Serverless / bundled transports:** export `gatewayConfig` via `defineConfig` from
     `@graphql-hive/gateway` with explicit `transports` entries for each stamped kind.
   - **Hive Console:**

```ts
import { defineConfig } from '@graphql-hive/gateway'

export const gatewayConfig = defineConfig({
  supergraph: {
    type: 'hive',
    endpoint: process.env.HIVE_CDN_ENDPOINT!,
    key: process.env.HIVE_CDN_KEY!
  }
})
```

- **Apollo GraphOS:**

```ts
import { defineConfig } from '@graphql-hive/gateway'

export const gatewayConfig = defineConfig({
  supergraph: {
    type: 'graphos',
    graphRef: process.env.APOLLO_GRAPH_REF!,
    apiKey: process.env.APOLLO_KEY!
  }
})
```

- **Local file:** `supergraph: './supergraph.graphql'` (or omit `gateway.config.ts` on Node / CLI).

4. Confirm required registry env vars are present without printing their values, then start Hive
   Gateway:
   - **Hive Console:**

```bash
pnpm exec hive-gateway supergraph \
  --hive-cdn-endpoint "$HIVE_CDN_ENDPOINT" \
  --hive-cdn-key "$HIVE_CDN_KEY"
```

- **Apollo GraphOS:**

```bash
pnpm exec hive-gateway supergraph "$APOLLO_GRAPH_REF" \
  --apollo-key "$APOLLO_KEY"
```

- **Local file:**

```bash
pnpm exec hive-gateway supergraph ./supergraph.graphql
```

## ALWAYS / NEVER / PREFER

- ALWAYS install every transport package stamped in the supergraph
- ALWAYS keep CDN and GraphOS secrets in the environment
- NEVER hardcode credentials into `gateway.config.ts`, scripts, or commits
- NEVER guess CDN endpoints, graph refs, subgraph URLs, or required transport packages
- PREFER Hive Gateway when the supergraph includes non-Connect Mesh protocols in-process

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Docs to fetch

- `/v2/serve/hive-gateway.md`
- `/v2/registry/hive-console.md`
- `/v2/registry/hive-console/external-composition.md`
- `/v2/registry/apollo-graphos.md`
- `/v2/serve-subgraph.md`
- `/v2/compose.md`
- `/v2/concepts/federation/terms.md`
