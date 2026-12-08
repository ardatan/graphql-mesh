# Validation (serve with Hive Gateway)

## Checklist

- [ ] `@graphql-hive/gateway` and every stamped `@graphql-mesh/transport-*` package are installed
- [ ] Registry or local supergraph source is configured
- [ ] Required env vars are set without printing values
- [ ] Hive Gateway starts without missing-transport errors
- [ ] A sample query to `http://localhost:4000/graphql` returns HTTP `200` for GraphQL, Connect, and
      Mesh transport fields that are configured

## Commands

```bash
pnpm exec hive-gateway supergraph ./supergraph.graphql
```
