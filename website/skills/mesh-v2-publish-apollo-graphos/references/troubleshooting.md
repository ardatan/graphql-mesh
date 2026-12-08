# Troubleshooting (publish to Apollo GraphOS)

| Problem                                    | Likely cause                                                          | Fix                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Composition rejects connect/link versions  | Federation / connect `@link` or GraphOS pipeline below required floor | Raise Federation `@link` to `v2.14`, confirm Router `2.15.0+`, and set the GraphOS build pipeline to `2.14.1+` for connect `v0.4` |
| Published graph cannot reach `@sql` fields | Non-Connect Mesh SDL published without a GraphQL peer                 | Host via Serve Subgraph and publish that live URL as `--routing-url`, or serve the supergraph on Hive Gateway                     |
| `rover` auth failures                      | Missing or wrong `APOLLO_KEY` / graph ref                             | Ask for correct env values; never paste keys into files                                                                           |
| Routing errors after publish               | `--routing-url` does not match the running subgraph                   | Align publish URL with Serve Subgraph / GraphQL listen URL                                                                        |
| Local compose differs from GraphOS         | Stale schema files or mismatched subgraph set                         | Re-emit SDL; ensure every subgraph in `supergraph.yaml` is published                                                              |

## ALWAYS / NEVER

- ALWAYS re-check after changing routing URLs
- NEVER bypass a failing `rover subgraph check` for production variants
