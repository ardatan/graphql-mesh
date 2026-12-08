# Validation (serve with Apollo Router)

## Checklist

- [ ] Every `non-connect-mesh` subgraph is listening on its `liveUrl` via Serve Subgraph (or
      `buildSubgraphSchema`)
- [ ] Published or local compose URLs match those live endpoints
- [ ] `router.yaml` includes `preview_connect_v0_4: true` on Router 2.15.x when using connect `v0.4`
      (omit on Router 2.16.0+)
- [ ] Router process starts without config errors
- [ ] A test GraphQL query returns HTTP `200`, the expected field data for Connect and Serve
      Subgraph fields, and no GraphQL `errors` (including subgraph routing failures)

## Sample query check

Send an operation to `http://<listen-address>/` that touches at least one Connect field and one
GraphQL / Serve Subgraph field when both exist.
