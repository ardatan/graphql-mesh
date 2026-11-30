---
name: mesh-v2-migration
description: >-
  Migrate GraphQL Mesh v0 (.meshrc) or v1 (generate-first mesh.config.ts) to Mesh v2 directive-first
  SDL. Also covers Schema Stitching cutover into Mesh Compose + Hive Gateway. Use when upgrading
  Mesh, replacing expose-all generate with selective .graphql, or moving stitching to
  Federation-ready subgraphs.
---

# Mesh v2: migration

## Product journey

| Era | Shape                                                                                 | Docs    |
| --- | ------------------------------------------------------------------------------------- | ------- |
| v0  | YAML `.meshrc`, built-in serve                                                        | `/docs` |
| v1  | Generate-first `mesh.config.ts` + Mesh Compose + Hive Gateway                         | `/v1`   |
| v2  | **Directive-first** Mesh SDL (Hand-write recommended); Generate remains for bootstrap | `/v2`   |

## Goal state (v2)

- Subgraphs are committed `.graphql` files (or generate-then-edit ownership).
- Compose lists `schema:` entries; selective `@connect` / protocol directives expose only needed
  fields.
- Serve on Hive Gateway (full) or Apollo Router (Connect).
- Do **not** treat perpetual expose-all loaders in `mesh.config.ts` as the recommended end state.

## From Mesh v0

1. Treat `.meshrc` sources as **inputs** (OpenAPI URL, SQL DSN, …), not as the forever config
   format.
2. Move compose to `mesh.config.ts` with `@graphql-mesh/compose-cli`.
3. Prefer: generate once per source → read SDL → edit down to required fields → `schema:`
   Hand-write.
4. Replace Mesh CLI serve with `hive-gateway` (or Router for Connect-only).
5. Docs: `/v2/guides/migration/from-v0-v1.md`, `/v2/guides/migration.md`.

## From Mesh v1

1. Keep Compose + Hive Gateway.
2. Shift authoring: Hand-write / generate-then-edit become first-class; directive-first is the
   recommended path.
3. Replace "always regenerate expose-all" with owned `.graphql` where the API surface is stable.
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
3. Confirm you did not reintroduce expose-all as the default after cutover.

## Related skills

- `mesh-v2-directive-first` -- day-to-day authoring and Swagger + `.graphql` → supergraph assembly.
