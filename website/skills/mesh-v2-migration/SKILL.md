---
name: mesh-v2-migration
description: >-
  Migrate GraphQL Mesh v0 (.meshrc) or v1 (generate-first mesh.config.ts) to Mesh v2 selective SDL.
  Also covers Schema Stitching cutover into Mesh Compose + Hive Gateway. Use this skill when: (1)
  upgrading Mesh v0 or v1 to v2, (2) moving from perpetual expose-all generate to owned .graphql (or
  Generate + filter), (3) moving Schema Stitching to Federation-ready Mesh subgraphs, (4) validating
  a Mesh v2 cutover before serve.
metadata:
  version: '1.1.0'
---

# Mesh v2: migration

## Process

- [ ] Step 1: Identify the source era (v0 / v1 / Schema Stitching) and list live upstreams
- [ ] Step 2: Pick the v2 path per source (Hand-write, Generate, or Generate-then-edit)
- [ ] Step 3: Produce subgraph `.graphql` (and/or intentional filtered generate)
- [ ] Step 4: Compose with `mesh-compose` and fix errors
- [ ] Step 5: Follow [validation](references/validation.md), then
      [troubleshooting](references/troubleshooting.md) if checks fail
- [ ] Step 6: Serve on Hive Gateway (or Apollo Router for Connect-only) and run one client query

## Product journey

| Era | Shape                                                             | Docs    |
| --- | ----------------------------------------------------------------- | ------- |
| v0  | YAML `.meshrc`, built-in serve                                    | `/docs` |
| v1  | Generate-first `mesh.config.ts` + Mesh Compose + Hive Gateway     | `/v1`   |
| v2  | Generate / Hand-write / Generate-then-edit SDL; Agent and AI docs | `/v2`   |

## Goal state (v2)

- Subgraphs are committed `.graphql` files and/or intentional Generate with filtering.
- Compose lists `schema:` and/or `sourceHandler` entries; expose the fields you serve.
- Serve on Hive Gateway (full) or Apollo Router (Connect).
- Perpetual unfiltered expose-all is optional discovery, not the forever default.

## From Mesh v0

1. Treat `.meshrc` sources as **inputs** (OpenAPI URL, SQL DSN, ...), not as the forever config
   format.
2. Move compose to `mesh.config.ts` with `@graphql-mesh/compose-cli`.
3. Generate once per source -> read SDL -> edit/filter to required fields -> `schema:` ownership
   when stable.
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

## ALWAYS / NEVER / PREFER

- ALWAYS validate with `mesh-compose` before calling the cutover done
- ALWAYS keep upstream credentials in env vars; never commit `.meshrc` secrets into v2 examples
- NEVER invent new YAML `.meshrc` for greenfield Mesh v2 work
- PREFER selective owned SDL once the client field list is known
- PREFER `mesh-v2-directive-first` for day-to-day authoring after cutover

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Related skills

- `mesh-v2-directive-first` -- day-to-day authoring and multi-protocol assembly
- Agent and AI hub: append `/v2/ai.md` to the docs base URL (`https://graphql-mesh.dev` in
  production, or the PR preview origin)
