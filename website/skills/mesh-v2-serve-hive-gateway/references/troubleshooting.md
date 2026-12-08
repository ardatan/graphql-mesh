# Troubleshooting (serve with Hive Gateway)

| Problem                                 | Likely cause                                         | Fix                                                      |
| --------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| Missing transport / cannot load kind    | Transport package not installed for a stamped kind   | Install the matching `@graphql-mesh/transport-*` package |
| CDN / Uplink fetch fails                | Bad endpoint or key                                  | Confirm env values with the user; never log secrets      |
| Connectors compose missing on Hive CDN  | External composition not registered before publish   | Run `mesh-v2-hive-external-composition`, then republish  |
| Upstream connection errors for SQL/gRPC | Wrong `@transport(location:)` or missing credentials | Fix location / env; restart gateway                      |
| Serverless bundle missing transports    | `transports` map incomplete in `gateway.config.ts`   | Add explicit entries for every stamped kind              |

## ALWAYS / NEVER

- ALWAYS reinstall transports after adding a new Mesh protocol subgraph
- NEVER commit `HIVE_CDN_KEY` or `APOLLO_KEY`
