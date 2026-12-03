---
name: mesh-v2-directive-first
description: >-
  Author and assemble GraphQL Mesh supergraphs with selective Hand-write SDL (@connect / Mesh
  protocol directives), or Generate + filter for large specs across OpenAPI, SQL, gRPC, GraphQL, and
  more. Use for GraphQL Mesh setups and AI-assisted subgraph authoring.
---

# GraphQL Mesh: selective expose

## Paths

1. **Selective Hand-write** (preferred for agents): commit `.graphql` that connects/exposes the
   fields you need (`@connect` / `@source`, `@sql` / `@protobuf__rpc`, Federation `@key` /
   `@lookup`, …). Compose with `schema:` entries. Serve on **Hive Gateway** (full) or **Apollo
   Router** (Connect).
2. **Generate** (`mesh.config.ts` loaders): emit SDL from OpenAPI, SQL, protobuf, …. Strong for
   **large specs** -- then filter with transforms or Generate-then-edit.
3. **Generate-then-edit**: emit once, own the `.graphql`, continue as Hand-write.

Humans and agents share one Hand-write `.graphql` contract (no separate AI dialect).

## Agent flow (multi-protocol → one supergraph)

Typical request:

> Here are OpenAPI and/or SQL and/or proto and/or `.graphql` inputs. Connect fields X, Y, Z into one
> supergraph.

Do this:

1. Read site `llms.txt` (navigation only).
2. Read this skill and the migration skill when cutting over from v0/v1.
3. For each upstream, selective expose **or** generate-then-filter:
   - OpenAPI/REST → `@source` + `@connect`
   - SQL → `@sql`
   - gRPC → `@protobuf__rpc` + `@transport`
   - GraphQL → `@key` / entity hops; `@resolveTo` / Connect only as needed
4. Compose with `schema: './….graphql'` and/or intentional loaders.
5. `mesh-compose -o supergraph.graphql`, then `hive-gateway supergraph` (or Router for
   Connect-only).

## Hard rules

- Prefer **selective** fields over dumping every operation; Generate + filter is OK when catalogs
  are huge.
- Import `@link` for every directive family; for each `@composeDirective(name: "@X")` include a
  matching local `directive @X` definition (Connect `@connect`/`@source`: `@link` only).
- Binders: `$args`, `$this`, `selection` / protocol `args` per Mesh selection mapping.
- Gateway matrix: Connect → Hive Gateway **and** Apollo Router; `@sql` / `@protobuf__rpc` / Mongo /
  … → **Hive Gateway** only (or Serve Subgraph peers behind Router).
- Output Mesh subgraph SDL (and Compose config). Do not invent YAML `.meshrc` for new v2 work.

## Docs to fetch (Markdown twins)

Use the docs base URL, then append the paths below.

- Production: `https://graphql-mesh.dev`
- PR previews: replace the origin with the preview host (for example
  `https://pr-9905.graphql-mesh-ai3.pages.dev`)

Examples: `https://graphql-mesh.dev/v2/ai.md`, `https://graphql-mesh.dev/llms.txt`.

Paths to append:

- Introduction: `/v2.md`
- Hand-write: `/v2/paths/hand-write.md`
- Generate: `/v2/paths/generate.md`
- Agent & AI: `/v2/ai.md`
- Agent flow: `/v2/ai/agent-flow.md`
- Agent skills: `/v2/ai/agent-skills.md`
- Copy prompt: `/v2/ai/copy-prompt.md`
- Directives: `/v2/directives.md`
- Selection mapping: `/v2/guides/selection-mapping.md`
- Composition: `/v2/compose.md`
- Federation definitions: `/v2/concepts/federation-definitions.md`
- Protocols: `/v2/protocols.md` (http-rest, sql, protobuf, …)
- AI-assisted authoring: `/v2/ai/ai-assisted-authoring.md`

Site `llms.txt` (same base URL) lists every `/v2/**.md` twin. Skills (this file) are the agent
lever; `llms.txt` is the site-for-LLMs index.
