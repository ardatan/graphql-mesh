# Compose errors

Run local composition after every SDL change:

```bash
pnpm exec mesh-compose -o supergraph.graphql
# or emit one subgraph:
pnpm exec mesh-compose --subgraph catalog -o catalog-subgraph.graphql
```

Fix errors before publish or serve.

## Common failures

| Symptom / message pattern                       | Likely cause                                                 | Fix                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown directive `@X` / missing definition     | Used `@X` without `@link` import and/or local `directive @X` | Add `@link` for the family; for Mesh protocol directives that need registry preserve, add `@composeDirective(name: "@X")` **and** a matching `directive @X` definition |
| `@composeDirective` without local directive def | Compose directive stamp without SDL definition               | Add `directive @X(...) on ...` matching the composed name                                                                                                              |
| Connect compose issues                          | Connect `@connect` / `@source` mishandled                    | Connect needs `@link` to the connect spec; it does **not** use Mesh `@composeDirective` the same way protocol directives do                                            |
| Entity / key composition errors                 | Mismatched `@key` fields or unresolvable contributions       | Align keys; see [entity patterns](entity-patterns.md)                                                                                                                  |
| Transport / location missing                    | Protocol subgraph missing `@transport` or `routingUrl`       | Set `@transport(location: ...)` and/or `routingUrl` for GraphQL peers                                                                                                  |
| Selection / binder errors at compose or runtime | Bad `$args` / `$this` paths                                  | See [selection and binders](selection-and-binders.md)                                                                                                                  |

## Connect vs other Mesh protocols

- **Connect (`@source` / `@connect`):** Hive Gateway and Apollo Router can execute Connect slices.
  Keep Federation `@link` versions required by the connect spec you import.
- **Other Mesh protocols (`@sql`, `@protobuf__rpc`, Mongo, Thrift, Neo4j, ...):** run on Hive
  Gateway (or via Serve Subgraph behind another gateway). Preserve directives through the registry
  with `@composeDirective` plus matching `directive` definitions when publishing.

## Checklist

- [ ] `mesh-compose` exits `0`
- [ ] Every used directive family has `@link`
- [ ] Every `@composeDirective(name: "@X")` has a local `directive @X`
- [ ] Supergraph or subgraph files are the ones you publish and serve (no stale paths)
