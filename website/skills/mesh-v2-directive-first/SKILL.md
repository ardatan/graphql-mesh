---
name: mesh-v2-directive-first
description: >-
  Author and assemble GraphQL Mesh supergraphs with selective Hand-write SDL (@connect / Mesh
  protocol directives), or Generate + filter for large specs across OpenAPI, SQL, gRPC, GraphQL, and
  more. Use this skill when: (1) building or editing Mesh v2 subgraph SDL, (2) connecting OpenAPI,
  SQL, gRPC, or GraphQL sources into one supergraph, (3) choosing Hand-write vs Generate vs
  Generate-then-edit, (4) fixing selection binders, entity keys, or mesh-compose errors.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: selective expose

## Process

Follow this process. Do not skip steps.

- [ ] Step 1: Collect upstream inputs (OpenAPI / SQL / proto / `.graphql`) and the field list to
      expose
- [ ] Step 2: Choose a path (Hand-write, Generate, or Generate-then-edit) per source
- [ ] Step 3: Read [selection and binders](references/selection-and-binders.md) before writing
      mappings
- [ ] Step 4: Apply [entity patterns](references/entity-patterns.md) when types span subgraphs
- [ ] Step 5: Compose with `mesh-compose`, then fix errors using
      [compose errors](references/compose-errors.md)
- [ ] Step 6: Serve on Hive Gateway (full Mesh) or Apollo Router (Connect-compatible slices) and run
      one client query

## Paths

1. **Selective Hand-write** (preferred for agents): commit `.graphql` that connects or exposes the
   fields you need (`@connect` / `@source`, `@sql` / `@protobuf__rpc`, Federation `@key` /
   `@lookup`, ...). Compose with `schema:` entries.
2. **Generate** (`mesh.config.ts` loaders): emit SDL from OpenAPI, SQL, protobuf, and similar.
   Strong for large specs; then filter with transforms or Generate-then-edit.
3. **Generate-then-edit**: emit once, own the `.graphql`, continue as Hand-write.

Humans and agents share one Hand-write `.graphql` contract (no separate AI dialect).

## Agent flow (multi-protocol to one supergraph)

Typical request:

> Here are OpenAPI and/or SQL and/or proto and/or `.graphql` inputs. Connect fields X, Y, Z into one
> supergraph.

Do this:

1. Read site `llms.txt` (navigation only).
2. Read this skill and the migration skill when cutting over from v0/v1.
3. For each upstream, selective expose or generate-then-filter:
   - OpenAPI/REST -> `@source` + `@connect`
   - SQL -> `@sql`
   - gRPC -> `@protobuf__rpc` + `@transport`
   - GraphQL -> `@key` / entity hops; `@resolveTo` / Connect only as needed
4. Compose with `schema: './....graphql'` and/or intentional loaders.
5. `mesh-compose -o supergraph.graphql`, then `hive-gateway supergraph` (or Router for
   Connect-only).

## DO / DO NOT

```graphql
# DO - selective Query fields with explicit binders
type Query {
  track(id: ID!): Track
    @connect(source: "rest", http: { GET: "/tracks/{$args.id}" }, selection: "id name")
}

# DO NOT - dump every generated operation when the client needs a small surface
# (prefer Hand-write or Generate + filter instead of perpetual expose-all)
```

```graphql
# DO - import @link for every directive family you use
# DO - for each @composeDirective(name: "@X") include a matching local directive @X definition
# DO NOT - invent YAML .meshrc for new Mesh v2 work
```

## ALWAYS / NEVER / PREFER

- ALWAYS ask for missing upstream URLs, credentials, and the field list before guessing
- ALWAYS run `mesh-compose` after SDL edits and fix compose errors before serve
- ALWAYS keep `@link` imports aligned with the directives used in the file
- NEVER invent selection syntax or directive arguments that are not in Mesh docs or this skill
- NEVER print secrets (`$env` values, tokens, DSNs) into chat, commits, or examples
- PREFER selective Hand-write for small, stable APIs; PREFER Generate + filter for huge catalogs
- PREFER Hive Gateway when any non-Connect Mesh protocol is in the supergraph
- PREFER owned `.graphql` once the surface is stable (Generate-then-edit)

## Reference files

- [Selection and binders](references/selection-and-binders.md) - `$args`, `$this`, `$batch`,
  selection
- [Entity patterns](references/entity-patterns.md) - `@key`, stubs, fills, `@resolveTo`
- [Compose errors](references/compose-errors.md) - common `mesh-compose` failures and fixes

## Docs to fetch (Markdown twins)

Use the docs base URL, then append the paths below.

- Production: `https://graphql-mesh.dev`
- PR previews: replace the origin with the preview host (for example
  `https://pr-9854.graphql-mesh-ai3.pages.dev`)

Paths to append:

- Introduction: `/v2.md`
- Hand-write: `/v2/paths/hand-write.md`
- Generate: `/v2/paths/generate.md`
- Agent flow: `/v2/ai/agent-flow.md`
- Selection mapping: `/v2/guides/selection-mapping.md`
- Entities: `/v2/guides/entities-across-subgraphs.md`
- Composition: `/v2/compose.md`
- Directives: `/v2/directives.md`
- Protocols: `/v2/protocols.md`
- Federation terms: `/v2/concepts/federation/terms.md`

Site `llms.txt` (same base URL) lists every `/v2/**.md` twin. Skills are the agent lever; `llms.txt`
is the site-for-LLMs index.
