---
name: mesh-v2-directive-first
description: >-
  Author and assemble GraphQL Mesh v2 supergraphs with directive-first SDL (@connect / Mesh protocol
  directives). Prefer selective connect/expose over expose-all Generate via mesh.config.ts. Use for
  new Mesh v2 setups, OpenAPI or Swagger plus .graphql stitching, and AI-assisted subgraph
  authoring.
---

# Mesh v2: directive-first

## Recommended path

1. **Directive-first** (default): commit `.graphql` subgraph SDL that connects and exposes **only**
   the fields you need (`@connect` / `@source`, Mesh protocol directives such as `@sql` /
   `@protobuf__rpc`, Federation `@key` / `@lookup`, …). Feed those files into Mesh Compose
   (`schema:` entries). Serve on **Hive Gateway** (full Mesh surface) or **Apollo Router**
   (Connect-compatible).
2. **Generate** (`mesh.config.ts` loaders, expose-all emit): bootstrap or discover shapes. Not the
   long-term recommended product path.
3. **Generate-then-edit**: emit once, take ownership of the `.graphql`, then continue as Hand-write.

Humans and agents share one Hand-write contract. There is no separate "AI write" dialect.

## Agent flow (Swagger + GraphQL → one supergraph)

Typical request:

> Here is OpenAPI/Swagger for service A and a `.graphql` for service B. Connect fields X, Y, Z into
> one supergraph.

Do this:

1. Read public Mesh docs index: site `llms.txt` (navigation only).
2. Read this skill and the Mesh migration skill when cutting over from v0/v1.
3. For each upstream:
   - OpenAPI/Swagger/REST → author or trim `@source` + `@connect` fields (selective expose), **or**
     generate once then edit down to the named fields.
   - Existing GraphQL → Federation `@key` / entity hops; Mesh `@resolveTo` only when needed for
     additional fields.
4. Wire subgraphs in Compose with `schema: './….graphql'` (directive-first), not perpetual
   expose-all loaders.
5. `mesh-compose -o supergraph.graphql`, then `hive-gateway supergraph` (or Apollo Router for
   Connect-only).

## Hard rules

- Prefer **selective** `@connect` / protocol fields over dumping every OpenAPI operation.
- Import `@link` for every directive family; for each `@composeDirective(name: "@X")` include a
  matching local `directive @X` definition (Connect `@connect`/`@source` are Connect-composition:
  `@link` only).
- Binders: `$args`, `$this`, `selection` / protocol `args` per Mesh selection mapping. Do not invent
  REST paths that ignore the OpenAPI.
- Gateway matrix: Connect → Hive Gateway **and** Apollo Router; `@sql` / `@protobuf__rpc` / Mongo /
  … → **Hive Gateway** only (or Serve Subgraph peers behind Router).
- Output Mesh subgraph SDL (and Compose config). Do not invent YAML `.meshrc` for new v2 work.

## Docs to fetch (Markdown twins)

- Introduction: `/v2.md`
- Hand-write: `/v2/paths/hand-write.md`
- Agent flow guide: `/v2/guides/agent-flow.md`
- Agent skills hub: `/v2/guides/agent-skills.md`
- Directives: `/v2/directives.md`
- Selection mapping: `/v2/guides/selection-mapping.md`
- Composition: `/v2/compose.md`
- HTTP/REST: `/v2/protocols/http-rest.md`
- AI-assisted authoring: `/v2/guides/ai-assisted-authoring.md`

Site `llms.txt` lists every `/v2/**.md` twin. Skills (this file) are the agent lever; `llms.txt` is
the site-for-LLMs index.
