---
name: mesh-v2-publish-hive-console
description: >-
  Check and publish GraphQL Mesh subgraph SDL files to Hive Console using @graphql-hive/cli (hive
  schema:check and hive schema:publish), aligning --url with how subgraphs run. Use when publishing
  GraphQL or Mesh subgraphs to Hive Console; if Connectors are present, Hive Console external
  composition must be registered first (mesh-v2-hive-external-composition).
---

# GraphQL Mesh: publish to Hive Console

## Goal

Check and publish GraphQL Mesh subgraph SDL files to Hive Console with `@graphql-hive/cli`.

Note on Connectors: if any subgraph uses Connectors (`@source` / `@connect`, Federation v2.14), Hive
Console needs external composition first via the `mesh-v2-hive-external-composition` skill. External
composition is a temporary workaround needed only until Hive Console supports Connectors natively
(including newer Federation versions); once that lands, Hive Console will compose Mesh supergraphs
directly.

## Inputs to collect (ask for missing values instead of guessing)

- `HIVE_TARGET`: `<org>/<project>/<target>` (or confirm a target-scoped token without `--target`)
- `HIVE_TOKEN`: provided via environment variable (never pasted into code or chat)
- Target gateway: `hive-gateway` | `apollo-router`
- If any subgraph uses Connectors: whether Hive Console external composition is already registered
  and its Test passed (`registered` | `not registered`)
- Subgraphs list: for each subgraph:
  - `service`: subgraph name
  - `schema`: `.graphql` file path or `mesh.config.ts` subgraph name
  - `url`: live GraphQL or Serve Subgraph URL when `apollo-router` is used (for example
    `https://catalog-subgraph.example.com/graphql`); for Hive Gateway in-process Mesh subgraphs,
    upstream connections use `@transport(location: ...)` while `--url` registers the service

## Ordered steps

1. Inspect the subgraph SDL for `@source`, `@connect`, or Federation `v2.14`. If present, confirm
   Hive Console external composition is registered (the Test in Hive Console passed). If it is not
   registered, stop and send the user to `mesh-v2-hive-external-composition`
   (`/v2/registry/hive-console/external-composition`). If it is registered, continue with the
   remaining steps.
2. Ensure `@graphql-hive/cli` is installed as a devDependency:

```sh
npm i -D @graphql-hive/cli
```

3. Emit subgraph SDL if any subgraph comes from `mesh.config.ts`:

```bash
mesh-compose --subgraph catalog -o catalog-subgraph.graphql
# or emit every subgraph in one run:
mesh-compose --subgraph-all -o subgraphs
```

4. Confirm non-Connect Mesh directives in the SDL include `@composeDirective` and matching
   `directive` definitions so Hive Console preserves them.
5. Confirm `HIVE_TOKEN` (and `HIVE_TARGET` for org-scoped tokens) are set in the environment without
   printing their values.
6. Run `hive schema:check` for each subgraph (omit `--target` for target-scoped tokens):

```bash
pnpm exec hive schema:check \
  --registry.accessToken "$HIVE_TOKEN" \
  --target "$HIVE_TARGET" \
  --service <service> \
  <schema-file>
```

7. After checks pass, publish each subgraph with its matching `--url`:

```bash
pnpm exec hive schema:publish \
  --registry.accessToken "$HIVE_TOKEN" \
  --target "$HIVE_TARGET" \
  --service <service> \
  --url "<url>" \
  --author "$(git log -1 --format=%an)" \
  --commit "$(git rev-parse HEAD)" \
  <schema-file>
```

## Verification

- Confirm `hive schema:check` and `hive schema:publish` exit `0` and report a valid composed
  supergraph in Hive Console.
- Continue to `mesh-v2-serve-hive-gateway` or `mesh-v2-serve-apollo-router` with a Hive CDN access
  token (`HIVE_CDN_ENDPOINT` and `HIVE_CDN_KEY`).

## Guardrails

- Never print, echo, log, or commit `HIVE_TOKEN` or any secret/token.
- Never guess Hive target names, service names, or production subgraph URLs; ask for missing inputs.
- Never bypass failing schema checks.

## Docs to fetch

- `/v2/registry/hive-console.md`
- `/v2/registry/hive-console/external-composition.md`
- `/v2/serve/hive-gateway.md`
- `/v2/serve/apollo-router.md`
- `/v2/compose.md`
- `/v2/concepts/federation-definitions.md`
