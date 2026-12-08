# Validation (publish to Apollo GraphOS)

## Checklist

- [ ] Subgraph SDL files exist (from Hand-write or `mesh-compose --subgraph` / `--subgraph-all`)
- [ ] Connect subgraphs use Federation `v2.14` (`2.14.1+`) when on `connect/v0.4`, with GraphOS
      build pipeline `2.14.1+`
- [ ] Non-Connect Mesh subgraphs either keep `@composeDirective` + `directive` defs for Hive Gateway
      serve, or are hosted via Serve Subgraph with matching `--routing-url`
- [ ] `APOLLO_KEY` and `APOLLO_GRAPH_REF` are set (values not printed)
- [ ] Every `rover subgraph check` exits `0`
- [ ] Every `rover subgraph publish` exits `0` with a composed supergraph and no composition errors

## Commands

```bash
rover subgraph check "$APOLLO_GRAPH_REF" --name <name> --schema <schema-file>
rover subgraph publish "$APOLLO_GRAPH_REF" --name <name> --schema <schema-file> --routing-url <routingUrl>
```
