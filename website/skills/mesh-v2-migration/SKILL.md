---
name: mesh-v2-migration
description: >-
  Migrate GraphQL Mesh v0 (.meshrc) or v1 (generate-first mesh.config.ts) to Mesh v2 selective SDL.
  Also covers Schema Stitching cutover into Mesh Compose + Hive Gateway. Use when upgrading Mesh,
  moving from perpetual expose-all generate to owned .graphql (or Generate + filter), or moving
  stitching to Federation-ready subgraphs.
---

# Mesh v2: migration

## Product journey

| Era | Shape                                                                                                                                      | Docs    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| v0  | YAML `.meshrc`, built-in serve                                                                                                             | `/docs` |
| v1  | Generate-first `mesh.config.ts` + Mesh Compose + Hive Gateway                                                                              | `/v1`   |
| v2  | Generate / Hand-write / Generate-then-edit SDL (agents: selective Hand-write first, or Generate + filter for large specs); Agent & AI docs | `/v2`   |

## Goal state (v2)

- Subgraphs are committed `.graphql` files and/or intentional Generate with filtering.
- Compose lists `schema:` and/or `sourceHandler` entries; expose the fields you serve.
- Serve on Hive Gateway (full) or Apollo Router (Connect).
- Perpetual unfiltered expose-all is optional discovery -- not required as the forever default.

## From Mesh v0

1. Treat `.meshrc` sources as **inputs** (OpenAPI URL, SQL DSN, …), not as the forever config
   format.
2. Move compose to `mesh.config.ts` with `@graphql-mesh/compose-cli`.
3. Generate once per source → read SDL → edit/filter to required fields → `schema:` ownership when
   stable.
4. Replace Mesh CLI serve with `hive-gateway` (or Router for Connect-only).
5. Docs: `/v2/guides/migration/from-v0-v1.md`, `/v2/guides/migration.md`.

## From Mesh v1

1. Keep Compose + Hive Gateway.
2. Hand-write / generate-then-edit are first-class peers to Generate.
3. Prefer owned `.graphql` where the API surface is stable; keep Generate + filter for large
   catalogs.
4. HTTP mapping uses `@connect` / `@source` (HTTP/REST Connectors).

## From Schema Stitching

1. Map type-merging / `stitchSchemas` concerns to Federation `@key` + entity hops (`@lookup` /
   `@merge` for list/batch) and Mesh `@resolveTo` where additional fields are needed.
2. Prefer subgraph SDL + Mesh Compose over a long-lived stitch-only gateway.
3. Docs: `/v2/guides/migration/from-stitching.md`.

## Validation

1. `mesh-compose` accepts every subgraph file (missing `directive` defs → fix `@composeDirective`
   pairs).
2. One client query on Hive Gateway; Connect-only slices may also run on Apollo Router.
3. Confirm the served field list matches what clients need (selective or filtered generate).

## Related skills

- `mesh-v2-directive-first` -- day-to-day authoring and multi-protocol → supergraph assembly.
- Agent & AI hub: append `/v2/ai.md` to the docs base URL (`https://the-guild.dev/graphql/mesh` in
  production; replace the **entire** base for root-mounted previews).
