# Troubleshooting (publish to Hive Console)

| Problem                                          | Likely cause                                         | Fix                                                                                                                                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compose fails on Connectors                      | External composition not registered                  | Stop; run `mesh-v2-hive-external-composition` until Test passes                                                                                                                                         |
| Mesh protocol directives disappear after publish | Missing `@composeDirective` / local `directive` defs | Add both before `hive schema:publish`                                                                                                                                                                   |
| Auth errors from Hive CLI                        | Bad or missing `HIVE_TOKEN` / target                 | Ask for correct env values; never embed tokens in scripts                                                                                                                                               |
| Gateway cannot reach published services          | `--url` does not match how the subgraph runs         | Align `--url` with Serve Subgraph / GraphQL listen URL when using Apollo Router; for Hive Gateway in-process Mesh, rely on `@transport(location:)` and still register a service URL as required by Hive |
| Checks fail after SDL edit                       | Breaking change vs existing target                   | Inspect Hive check output; fix SDL or use a non-production target while iterating                                                                                                                       |

## ALWAYS / NEVER

- ALWAYS re-run `hive schema:check` after changing Connect or `@composeDirective` stamps
- NEVER publish when external composition is required but not registered
