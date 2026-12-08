---
name: mesh-v2-publish-apollo-graphos
description: >-
  Check and publish GraphQL Mesh subgraph SDL files to Apollo GraphOS using Rover (rover subgraph
  check and rover subgraph publish), aligning --routing-url with how each subgraph is served
  (GraphQL, Connect-only, or Serve Subgraph). Use this skill when: (1) publishing Mesh subgraphs to
  Apollo GraphOS, (2) running rover subgraph check before publish, (3) aligning routing URLs for
  GraphQL, Connect-only, or Serve Subgraph peers, (4) debugging GraphOS publish or composition
  failures for Mesh SDL.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: publish to Apollo GraphOS

## Process

- [ ] Step 1: Collect inputs (graph ref, subgraph list, kinds, routing URLs)
- [ ] Step 2: Emit subgraph SDL from `mesh.config.ts` when needed
- [ ] Step 3: Validate Mesh-specific requirements (Connect versions, Serve Subgraph peers)
- [ ] Step 4: Optional local `rover supergraph compose`
- [ ] Step 5: `rover subgraph check`, then `rover subgraph publish`
- [ ] Step 6: Follow [validation](references/validation.md); use
      [troubleshooting](references/troubleshooting.md) on failure

## Goal

Check and publish GraphQL Mesh subgraph SDL files to Apollo GraphOS using Rover with matching
`--routing-url` values.

## Inputs to collect (ask for missing values instead of guessing)

- `APOLLO_GRAPH_REF`: `<graph-id>@<variant>` (for example `my-graph@current`)
- `APOLLO_KEY`: provided via environment variable (never pasted into code or chat)
- Subgraphs list: for each subgraph:
  - `name`: subgraph name
  - `schema`: `.graphql` file path or `mesh.config.ts` subgraph name
  - `kind`: `graphql` | `connect-only` | `non-connect-mesh`
  - `routingUrl`: live GraphQL or Serve Subgraph URL when Apollo Router calls it (for example
    `https://catalog-subgraph.example.com/graphql`); for `connect-only` with no GraphQL server, use
    a placeholder such as `https://<name>.invalid/graphql`
- Optional local composition check: `yes` | `no`

## Ordered steps

1. Emit subgraph SDL if any subgraph comes from `mesh.config.ts`:

```bash
pnpm exec mesh-compose --subgraph catalog -o catalog-subgraph.graphql
# or emit every subgraph in one run:
pnpm exec mesh-compose --subgraph-all -o subgraphs
# (npx mesh-compose … works the same when you prefer npm)
```

2. Validate Mesh specifics before checking:
   - Connectors (`connect/v0.4` with `@source` / `@connect`) require Federation `v2.14` (`2.14.1+`),
     Apollo Router `2.15.0+`, and a GraphOS build pipeline of at least `2.14.1`.
   - Non-Connect Mesh protocols (`@sql`, `@protobuf__rpc`, `@mongo__*`, binary `@thrift__rpc`,
     Neo4j, SOAP-as-Connect) are not executed directly by Apollo Router; confirm each is hosted via
     Serve Subgraph (`hive-gateway subgraph` or `buildSubgraphSchema`) and `routingUrl` matches its
     live GraphQL endpoint. If serving from GraphOS on Hive Gateway instead, keep
     `@composeDirective` and matching `directive` definitions in the SDL.
3. Optional local composition check: create `supergraph.yaml` and run Rover:

```yaml
federation_version: =2.14.1
subgraphs:
  <name>:
    routing_url: <routingUrl>
    schema:
      file: <schema-file>
```

```bash
rover supergraph compose --config ./supergraph.yaml > supergraph.graphql
```

4. Confirm `APOLLO_KEY` and `APOLLO_GRAPH_REF` are present in the environment without printing their
   values.
5. Run schema checks for each subgraph:

```bash
rover subgraph check "$APOLLO_GRAPH_REF" \
  --name <name> \
  --schema <schema-file>
```

6. Publish each subgraph with its matching `--routing-url`:

```bash
rover subgraph publish "$APOLLO_GRAPH_REF" \
  --name <name> \
  --schema <schema-file> \
  --routing-url <routingUrl>
```

## ALWAYS / NEVER / PREFER

- ALWAYS keep `APOLLO_KEY` in the environment; never print or commit it
- ALWAYS match `--routing-url` to the live Serve Subgraph or GraphQL URL
- NEVER guess graph refs, subgraph names, or production routing URLs
- PREFER local `rover supergraph compose` when iterating on multiple subgraphs
- PREFER continuing to `mesh-v2-serve-apollo-router` or `mesh-v2-serve-hive-gateway` after publish

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Docs to fetch

- `/v2/registry/apollo-graphos.md`
- `/v2/serve/apollo-router.md`
- `/v2/serve-subgraph.md`
- `/v2/compose.md`
- `/v2/concepts/federation/terms.md`
