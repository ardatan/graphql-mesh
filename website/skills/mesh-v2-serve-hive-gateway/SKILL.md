---
name: mesh-v2-serve-hive-gateway
description: >-
  Configure and run Hive Gateway (@graphql-hive/gateway) to serve a GraphQL Mesh supergraph from a
  local supergraph.graphql file, Hive Console CDN, or Apollo GraphOS Uplink, with Node/CLI
  auto-loaded transports or explicit serverless transport maps. Use when serving a Mesh supergraph
  on Hive Gateway.
---

# GraphQL Mesh: serve with Hive Gateway

## Goal

Configure and start Hive Gateway for a GraphQL Mesh supergraph from a local `supergraph.graphql`
file, Hive Console CDN, or Apollo GraphOS.

## Inputs to collect (ask for missing values instead of guessing)

- Supergraph source: `local-file` | `hive-cdn` | `apollo-graphos`
- Runtime target: `node-cli` | `serverless-bundled`
- Non-Connect Mesh transports stamped in the supergraph (`sql`, `protobuf`, `mongo`, `thrift`,
  `neo4j`, or `none`)
- If `local-file`: path to `supergraph.graphql` (or `mesh.config.ts` to compose it first)
- If `hive-cdn`: `HIVE_CDN_ENDPOINT` and `HIVE_CDN_KEY` via environment variables
- If `apollo-graphos`: `APOLLO_GRAPH_REF` (`<graph-id>@<variant>`) and `APOLLO_KEY` via environment
  variables

## Ordered steps

1. Install `@graphql-hive/gateway` plus every `@graphql-mesh/transport-*` package stamped by the
   supergraph SDL (for example `@graphql-mesh/transport-sql`, `@graphql-mesh/transport-protobuf`,
   `@graphql-mesh/transport-connect` if needed).
2. If using `local-file` and `supergraph.graphql` is not yet generated, run:

```bash
pnpm exec mesh-compose -o supergraph.graphql
```

3. Create `gateway.config.ts` only when needed (required for `serverless-bundled` explicit
   `transports`, or when configuring registry sources, plugins, or `webhooks: true` in code):
   - **Serverless / bundled transports:** export `gatewayConfig` via `defineConfig` from
     `@graphql-hive/gateway` with explicit `transports` entries for each stamped kind.
   - **Hive CDN:**
     `supergraph: { type: 'hive', endpoint: process.env.HIVE_CDN_ENDPOINT!, key: process.env.HIVE_CDN_KEY! }`.
   - **Apollo GraphOS:**
     `supergraph: { type: 'graphos', graphRef: process.env.APOLLO_GRAPH_REF!, apiKey: process.env.APOLLO_KEY! }`.
4. Confirm required registry env vars are present without printing their values, then start Hive
   Gateway:
   - **Local file:**

```bash
pnpm exec hive-gateway supergraph
```

- **Hive CDN:**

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

## Verification

- Send a sample GraphQL query to `http://localhost:4000/graphql` covering the configured subgraphs
  and confirm HTTP `200` with expected data.

## Guardrails

- Never print, echo, log, or commit `HIVE_CDN_KEY`, `APOLLO_KEY`, or any secret/token.
- Never hardcode credentials into `gateway.config.ts`, scripts, or commits.
- Never guess CDN endpoints, graph refs, or required transport packages; ask for missing inputs.

## Docs to fetch

- `/v2/serve/hive-gateway.md`
- `/v2/registry/hive-console.md`
- `/v2/registry/apollo-graphos.md`
- `/v2/compose.md`
