---
name: mesh-v2-serve-apollo-router
description: >-
  Serve a GraphQL Mesh supergraph with Apollo Router using Apollo GraphOS Uplink, Hive Console CDN
  (custom Apollo Router build / hive-apollo-router-plugin), or a local supergraph file, including
  hosting non-Connect Mesh subgraphs via Serve Subgraph and matching published subgraph URLs. Use
  this skill when: (1) configuring or running Apollo Router with Mesh subgraphs, (2) choosing
  GraphOS, Hive CDN, or a local supergraph file as the source, (3) hosting non-Connect Mesh
  subgraphs via Serve Subgraph for Router, (4) debugging Router startup or subgraph routing with
  Mesh SDL.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: serve with Apollo Router

## Process

- [ ] Step 1: Collect supergraph source, listen address, and subgraph kinds/URLs
- [ ] Step 2: Host every non-Connect Mesh subgraph via Serve Subgraph (or switch to Hive Gateway)
- [ ] Step 3: Align published or composed URLs with live subgraph endpoints
- [ ] Step 4: Write `router.yaml` and start Router for the chosen source
- [ ] Step 5: Follow [validation](references/validation.md); use
      [troubleshooting](references/troubleshooting.md) on failure

## Goal

Serve a Mesh supergraph with Apollo Router (Apollo GraphOS, Hive Console, or a local supergraph
file), ensuring every non-Connect Mesh subgraph is served via Serve Subgraph and published with a
matching URL.

## Inputs to collect (ask for missing values instead of guessing)

- Supergraph source: `graphos` | `hive-console` | `local-file`
- Router listen address (default `0.0.0.0:4000`)
- Subgraphs list: for each subgraph:
  - `name`: subgraph name
  - `kind`: `graphql` | `connect-only` | `non-connect-mesh`
  - `schema`: file path or `mesh.config.ts` subgraph name
  - `liveUrl`: live GraphQL endpoint URL for `graphql` and `non-connect-mesh` (for `connect-only`,
    backing GraphQL URL if hybrid or a placeholder such as `https://<name>.invalid/graphql`)
- If `graphos`: `APOLLO_GRAPH_REF` (`<graph-id>@<variant>`) and `APOLLO_KEY` via env var
- If `hive-console`: `HIVE_CDN_ENDPOINT` and `HIVE_CDN_KEY` via env var (plus `HIVE_TOKEN` /
  `HIVE_TARGET` if publishing now, and whether Connectors are used)

## Ordered steps

1. Check subgraph kinds and requirements:
   - Connect-only subgraphs (`connect/v0.4`) execute inside Apollo Router using
     `@source(http: { baseURL: ... })` and require Federation `v2.14` (`2.14.1+`) and Apollo Router
     `2.15.0+`.
   - Non-Connect Mesh subgraphs (`@sql`, `@protobuf__rpc`, `@mongo__*`, binary `@thrift__rpc`,
     Neo4j, SOAP-as-Connect) do not run directly in Apollo Router. Emit SDL and host each via Serve
     Subgraph so it listens at `liveUrl`:

```bash
pnpm exec mesh-compose --subgraph catalog -o catalog-subgraph.graphql
pnpm exec hive-gateway subgraph --port 4001 catalog-subgraph.graphql
```

     (or host with `buildSubgraphSchema` from `@graphql-mesh/subgraph` on Yoga / Node).

2. Ensure published or composed URLs match `liveUrl` so `@join__graph(url: ...)` matches the running
subgraph endpoint:

- **Apollo GraphOS:** use `mesh-v2-publish-apollo-graphos`
  (`rover subgraph publish "$APOLLO_GRAPH_REF" --name <name> --schema <file> --routing-url <liveUrl>`).
- **Hive Console:** if Connectors are present, confirm external composition is configured first via
  `mesh-v2-hive-external-composition` (temporary workaround until Hive Console supports Connectors
  natively; package and Docker image from PR #9972 are not released yet). Publish with
  `hive schema:publish --service <name> --url "<liveUrl>" <file>`.
- **Local file:** set `routingUrl: '<liveUrl>'` on each subgraph in `mesh.config.ts` and run
  `mesh-compose -o supergraph.graphql`.

3. Create `router.yaml`:

```yaml
supergraph:
  listen: 0.0.0.0:4000
# Router 2.15.x only (Connect v0.4 preview gate); not needed on Router 2.16.0 and later
connectors:
  preview_connect_v0_4: true
```

4. Start Apollo Router using the matching source:
   - **Apollo GraphOS:**

```bash
APOLLO_KEY="$APOLLO_KEY" \
  APOLLO_GRAPH_REF="$APOLLO_GRAPH_REF" \
  ./router --config ./router.yaml
```

- **Hive Console** (use a build based on Apollo Router `2.15.0+` when Connect `v0.4` is present).
  Mount the `router.yaml` from step 3 so listen settings and the Connect `v0.4` preview flag apply:

```bash
docker run -p 4000:4000 \
  --env HIVE_CDN_ENDPOINT="$HIVE_CDN_ENDPOINT" \
  --env HIVE_CDN_KEY="$HIVE_CDN_KEY" \
  -v "$(pwd)/router.yaml:/dist/config/router.yaml" \
  --rm \
  ghcr.io/graphql-hive/apollo-router:latest \
  --config /dist/config/router.yaml
```

- **Local supergraph file:**

```bash
./router --config ./router.yaml --supergraph supergraph.graphql
```

## ALWAYS / NEVER / PREFER

- ALWAYS host non-Connect Mesh subgraphs via Serve Subgraph when using Apollo Router
- ALWAYS keep secrets in the environment; never print them
- NEVER point Apollo Router directly at unserved non-Connect Mesh directives
- NEVER guess subgraph URLs, graph refs, or CDN endpoints
- PREFER `mesh-v2-serve-hive-gateway` when many Mesh protocol transports should run in-process

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Docs to fetch

- `/v2/serve/apollo-router.md`
- `/v2/registry/apollo-graphos.md`
- `/v2/registry/hive-console.md`
- `/v2/serve-subgraph.md`
- `/v2/compose.md`
- `/v2/concepts/federation/terms.md`
