# Troubleshooting (serve with Apollo Router)

| Problem                                   | Likely cause                                                    | Fix                                                                                  |
| ----------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Router errors on `@sql` / protobuf fields | Non-Connect Mesh SDL expected to run inside Router              | Host those subgraphs with Serve Subgraph, or use `mesh-v2-serve-hive-gateway`        |
| Subgraph connection refused               | `routing-url` / compose URL mismatch                            | Republish or recompose with the live Serve Subgraph URL                              |
| Connect preview rejected                  | Router older than 2.15.0 or missing preview flag on 2.15.x      | Upgrade Router; set `connectors.preview_connect_v0_4: true` on 2.15.x                |
| Uplink / CDN fetch fails                  | Missing `APOLLO_KEY` / Hive CDN env                             | Set env vars without printing them; confirm endpoint values with the user            |
| Query 200 but empty/error paths           | Upstream REST/SQL/gRPC failure behind Connect or Serve Subgraph | Debug the subgraph process logs; confirm `@source` baseURL / `@transport(location:)` |

## ALWAYS / NEVER

- ALWAYS verify Serve Subgraph processes are up before blaming Router config
- NEVER commit `APOLLO_KEY`, `HIVE_CDN_KEY`, or `HIVE_TOKEN`
