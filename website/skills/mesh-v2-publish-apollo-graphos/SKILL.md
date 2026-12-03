---
name: mesh-v2-publish-apollo-graphos
description: >-
  Check and publish GraphQL Mesh subgraph SDL files to Apollo GraphOS using Rover (rover subgraph
  check and rover subgraph publish), aligning --routing-url with how each subgraph is served
  (GraphQL, Connect-only, or Serve Subgraph). Use when publishing Mesh subgraphs to Apollo GraphOS.
---

# GraphQL Mesh: publish to Apollo GraphOS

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
mesh-compose --subgraph < name > -o < name > -subgraph.graphql
# or emit every subgraph in one run:
mesh-compose --subgraph-all -o subgraphs
```

2. Validate Mesh specifics before checking:
   - Connectors (`connect/v0.4` with `@source` / `@connect`) require Federation `v2.14` (`2.14.1+`)
     and Apollo Router `2.15.0+`.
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

## Verification

- Confirm every `rover subgraph check` and `rover subgraph publish` exits `0` and reports a composed
  supergraph with no composition errors.
- Continue to `mesh-v2-serve-apollo-router` (or `mesh-v2-serve-hive-gateway`) to serve from GraphOS.

## Guardrails

- Never print, echo, log, or commit `APOLLO_KEY` or any secret/token.
- Never hardcode credentials into `supergraph.yaml`, scripts, or CI workflows.
- Never guess graph refs, subgraph names, or production routing URLs; ask for missing inputs.

## Docs to fetch

- `/v2/registry/apollo-graphos.md`
- `/v2/serve/apollo-router.md`
- `/v2/serve-subgraph.md`
- `/v2/compose.md`
- `/v2/concepts/federation-definitions.md`
