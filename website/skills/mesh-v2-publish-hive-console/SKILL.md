---
name: mesh-v2-publish-hive-console
description: >-
  Check and publish GraphQL Mesh subgraph SDL files to Hive Console using @graphql-hive/cli (hive
  schema:check and hive schema:publish), aligning --url with how subgraphs run. Use this skill when:
  (1) publishing GraphQL or Mesh subgraphs to Hive Console, (2) running hive schema:check before
  publish, (3) Connectors are present and Hive external composition must be confirmed first, (4)
  debugging Hive check/publish failures for Mesh SDL.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: publish to Hive Console

## Process

- [ ] Step 1: Collect Hive target, token, gateway target, and subgraph list
- [ ] Step 2: Emit subgraph SDL when inputs come from `mesh.config.ts`
- [ ] Step 3: If Connectors are present, confirm external composition is registered
- [ ] Step 4: Confirm `@composeDirective` pairs for non-Connect Mesh directives
- [ ] Step 5: Run `hive schema:check`, then `hive schema:publish`
- [ ] Step 6: Follow [validation](references/validation.md); use
      [troubleshooting](references/troubleshooting.md) on failure

## Goal

Check and publish GraphQL Mesh subgraph SDL files to Hive Console with `@graphql-hive/cli`.

Note on Connectors: if any subgraph uses Connectors (`@source` / `@connect`, Federation v2.14), Hive
Console needs external composition first via the `mesh-v2-hive-external-composition` skill. External
composition is a temporary workaround needed only until Hive Console supports Connectors natively
(including newer Federation versions); once that lands, Hive Console will compose Mesh supergraphs
directly.

## Inputs to collect (ask for missing values instead of guessing)

- `HIVE_TARGET`: `<org>/<project>/<target>` -- required for organization access tokens (even when
  the token is limited to one target). Omit `--target` only for legacy registry access tokens that
  are already bound to a single target.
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

1. Ensure `@graphql-hive/cli` is installed as a devDependency:

```sh
npm i -D @graphql-hive/cli
```

2. Emit subgraph SDL if any subgraph comes from `mesh.config.ts` (so later inspection has a file
   even when the input was only a config subgraph name):

```bash
pnpm exec mesh-compose --subgraph catalog -o catalog-subgraph.graphql
# or emit every subgraph in one run:
pnpm exec mesh-compose --subgraph-all -o subgraphs
# (npx mesh-compose … works the same when you prefer npm)
```

3. Inspect the subgraph SDL for `@source`, `@connect`, or Federation `v2.14`. If present, confirm
   Hive Console external composition is registered (the Test in Hive Console passed). If it is not
   registered, stop and send the user to `mesh-v2-hive-external-composition`
   (`/v2/registry/hive-console/external-composition`). If it is registered, continue with the
   remaining steps.
4. Confirm non-Connect Mesh directives in the SDL include `@composeDirective` and matching
   `directive` definitions so Hive Console preserves them.
5. Confirm `HIVE_TOKEN` (and `HIVE_TARGET` for organization access tokens) are set in the
   environment without printing their values.
6. Run `hive schema:check` for each subgraph (omit `--target` only for legacy registry access tokens
   that are already bound to a single target):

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

## ALWAYS / NEVER / PREFER

- ALWAYS confirm external composition before publishing Connectors to Hive Console
- ALWAYS keep `HIVE_TOKEN` in the environment; never print or commit it
- NEVER bypass failing schema checks
- NEVER guess Hive target names, service names, or production subgraph URLs
- PREFER continuing to `mesh-v2-serve-hive-gateway` or `mesh-v2-serve-apollo-router` after publish

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Docs to fetch

- `/v2/registry/hive-console.md`
- `/v2/registry/hive-console/external-composition.md`
- `/v2/serve/hive-gateway.md`
- `/v2/serve/apollo-router.md`
- `/v2/compose.md`
- `/v2/concepts/federation/terms.md`
