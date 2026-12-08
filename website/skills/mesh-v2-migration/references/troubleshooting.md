# Troubleshooting (migration)

| Problem                                         | Likely cause                                                               | Fix                                                                                        |
| ----------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Still editing `.meshrc` for new work            | Treating v0 YAML as the v2 contract                                        | Move inputs into loaders or Hand-write `.graphql`; keep YAML only as a temporary inventory |
| Compose fails on unknown directives             | Lost `@link` / `@composeDirective` / local `directive` defs during cutover | Restore stamps; see `mesh-v2-directive-first` compose-errors reference                     |
| Expose-all SDL too large for clients            | Unfiltered generate kept as forever default                                | Filter with transforms or switch to Hand-write / Generate-then-edit                        |
| Stitching gateway still required for type merge | Entity keys / fills not expressed in Federation-ready SDL                  | Add `@key` and entity fills (`@lookup` / `@merge` / Connect / protocol maps)               |
| Router cannot run `@sql` / protobuf subgraphs   | Non-Connect Mesh protocols pointed at Apollo Router directly               | Serve those subgraphs with Hive Gateway or Serve Subgraph peers                            |

## ALWAYS / NEVER

- ALWAYS keep a rollback path (previous compose output or registry variant) until the client query
  passes
- NEVER delete working upstream connection details before the v2 compose succeeds
