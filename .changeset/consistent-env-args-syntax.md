---
'@graphql-mesh/string-interpolation': minor
'@graphql-tools/stitch': minor
'@graphql-mesh/compose-cli': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/transport-sql': minor
'@graphql-mesh/transport-mongo': minor
'@graphql-mesh/transport-neo4j': minor
'@graphql-mesh/transport-thrift': minor
'@omnigraph/json-schema': minor
'@omnigraph/odata': minor
'@omnigraph/raml': minor
'@omnigraph/soap': minor
'@omnigraph/sql': minor
'@omnigraph/thrift': minor
---

Accept `$`-prefixed interpolation aliases consistently across Mesh: `{$env.*}`, `{$args.*}`, `{$context.*}`, `{$this.*}` (alias of `{root.*}`), and `{$request.headers.*}`, plus `$env.*` / `$args.*` in binder DSLs, without breaking legacy `{env.*}` / `{args.*}` / `{context.*}` / `{root.*}` forms.

### What changed

- **`@graphql-mesh/string-interpolation`**: `stringInterpolator` resolves `{$env.*}`, `{$args.*}`, `{$context.*}`, and `{$this.*}` alongside `{env.*}`, `{args.*}`, `{context.*}`, and `{root.*}` (while preserving exact property lookups if `$env`, `$args`, `$context`, or `$this` exist on data). `$this` maps onto the Mesh `root` parent object. Also resolves `{$request.headers.<name>}` / `{request.headers.<name>}` (and bracket form) from the incoming client request as a multi-value list: Fetch `context.request.headers` via `.get()` (case-insensitive; one-element list when present, `[]` when missing), with a fallback to legacy plain-object `context.headers` (arrays kept as-is). `{$request.headers.x->first}` / `->last` / `->size` are supported via `@graphql-mesh/json-selection` (`splitArrowMethods` / `applyArrowMethods`). Full method chains such as `->split` / `->get` / `->match` also evaluate through shared JSONSelection `evalPath`, so Connect HTTP templates and other braced interpolator sites share one implementation. Connectors `$("…")` / `$(n)` literals expand outside braces and work in `??` / `?!` RHS and Mesh `:default` text. A bare `{$request.headers.x}` placeholder returns the array; when embedded in a larger string it joins with `", "` (HTTP list semantics). Whole-string `->first:default` applies the default when the header is missing (`undefined` only; an explicit `null` selection still returns `null` before `:default`). Empty `$request.headers` lists also honor Mesh `:default`. Multi-placeholder templates splice from original positions so inserted values are not reprocessed as placeholders. Missing `{$request.headers…->first|modifier}` embeds stay empty instead of leaking the lookup key. `#` inside bracket-quoted header names (`['x#tenant']`) is preserved; double-quoted brackets may contain apostrophes (`["x'tenant.example"]`); dotted names may contain apostrophes (`x'tenant#/0`) without opening quote state; JSON Pointer suffixes such as `request.headers.x#/0` still split correctly. `getInterpolatedHeadersFactory` joins header lists with `", "` and omits empty lists. `getInterpolatedOptionsFactory` preserves typed placeholder values for WebSocket `connectionParams` and similar non-header maps. Empty `{}` stays literal text; multi-character custom delimiters match in full; `|` inside bracket-quoted header names stays part of the key. Apostrophes in dotted names (`x+'tenant`) and in legacy `:default` text (`Tell 'em|uppercase`) stay literal so `|` modifiers still apply. The `:default` separator scan is bracket-only so `{$request.headers.x'tenant:it's missing}` still splits on the colon. Nested `??` before `'a|b'|uppercase` still applies the modifier to the full literal. Paired quotes in legacy defaults (`{missing:"a|b"}`) keep the full default text. `parseInterpolationStrings` / `getInterpolationKeys` strip `->first`/`->last`/`->size` and do not treat `$request` / `request` as a GraphQL argument or context variable.
- **`@graphql-tools/stitch`, `@graphql-mesh/compose-cli`, and `@graphql-mesh/fusion-composition`**: `@resolveTo` planning and compose-time validation accept `{$args.*}`, `{$env.*}`, `{$context.*}`, `{$this.*}`, and `{$request.headers.*}` in `sourceArgs` and `additionalArgs` alongside the legacy unprefixed forms. Parent-field dependency collection and required-selection remaps treat `{$this…}` like `{root…}`. `loadGraphQLHTTPSubgraph` also interpolates `{env.*}` and `{$env.*}` in `schemaHeaders`.
- **`@graphql-mesh/transport-connect` and `@graphql-mesh/fusion-composition`**: `@connect` empty-string header checks, query-param union-input recovery, entity key rewrites (`rewriteArgsToThis`), and rename transforms handle both `{args.*}` and `{$args.*}` / `$args.*`. Connect HTTP `resolveTemplate` evaluates braced templates through Mesh `stringInterpolator` (including `{$request.headers…}`, `??` / `?!`, and method chains) and only applies path/query percent-encoding plus `|preEncoded`. Unbraced Connect `queryParams` expressions (`$args.ids->joinNotNull(",")`, `->match`, `->jsonStringify`, `->toString`, quoted statics) evaluate through shared `@graphql-mesh/json-selection` `evalConnectorsExpr` (no transport-local evaluator); braced Mesh templates still use Connect `resolveTemplate`. `evalConnectorsVarExpr` method chains share `evalPath`, including `->last`. Connect `from:` uses shared `resolveIncomingHeaderFromContext` (Fetch → plain request → plain context, join `", "`; empty Fetch strings fall through). Plain header arrays join with `", "`; an empty array is missing and falls through.
- **`@graphql-mesh/transport-sql`, `@omnigraph/sql`, `@graphql-mesh/transport-mongo`, `@graphql-mesh/transport-neo4j`, and `@graphql-mesh/transport-thrift`**: `@transport(location:)` (and Neo4j auth fields) interpolate `{env.*}` and `{$env.*}` at runtime while loaders preserve templates on emitted SDL; `@sql` and `@mongo__*` binders also accept `$env.*`, `{$env.*}`, `{env.*}`, `{$args.*}`, and `{args.*}` (failing closed on missing `$env` filter predicates). Unset `$env` SQL endpoints/locations (whole-value or embedded) no longer fall back to another database URL when Mesh opens the client; supplied clients still skip unused location templates; templated sqlite locations carry the loader `cwd`; Neo4j auth and SQL locations only rewrite `{env.*}` / `{$env.*}` so literal braces stay intact; mongo whole-pipeline binders are only the bare `$args.pipeline` key, while keyed stages such as `$match: $args.pipeline` and `$limit: $args.take` keep working. SQL/Mongo binder `$this` path semantics are unchanged.
- **`@omnigraph/json-schema`, `@omnigraph/odata`, `@omnigraph/raml`, `@omnigraph/soap`, and `@omnigraph/thrift`**: JSON Schema operation paths/headers accept `{$args.*}` in addition to `{args.*}`; `schemaHeaders` and `source` interpolate both `{env.*}` and `{$env.*}`; SOAP `soapHeaders` accept `{env.*}`, `{$env.*}`, `$env.*`, `{args.*}`, `{$args.*}`, and `$args.*`. Mesh→Connectors dollar-prefix rewrite (`toConnectPathTemplate`, including `{root.` → `{$this.}` and `{request.*}`) lives once in `@graphql-mesh/string-interpolation`; JSON Schema re-exports it and OData header emit consumes it. Only a single unmodified dotted `{$request.headers.X}` / `{context.headers.X}` header mapping promotes to Connect `from:` (compound templates, brackets, arrows, `:default`, `|modifier`, `??` / `?!`, padded names, and JSON Pointer suffixes such as `#/0` stay as `value:` templates).

### Migration

No breaking changes. Existing `{env.*}`, `{args.*}`, `{context.*}`, `{root.*}`, `{$env.*}`, `{$args.*}`, and binder `$args.*` / `$this.*` configurations continue to work as before. Preferred Mesh string-interpolation spelling is the `$`-prefixed form:

```graphql
# Before (still supported)
schema @transport(kind: "http", subgraph: "Users", location: "{env.USERS_URL}") {
  query: Query
}

type Book {
  author: Author
    @resolveTo(
      sourceName: "Authors"
      sourceTypeName: "Query"
      sourceFieldName: "author"
      sourceArgs: { id: "{root.authorId}", locale: "{context.locale}" }
    )
}

# After (preferred aliases; legacy forms still work)
schema @transport(kind: "http", subgraph: "Users", location: "{$env.USERS_URL}") {
  query: Query
}

type Book {
  author: Author
    @resolveTo(
      sourceName: "Authors"
      sourceTypeName: "Query"
      sourceFieldName: "author"
      sourceArgs: { id: "{$this.authorId}", locale: "{$context.locale}" }
    )
}
```

`$context` is the Mesh GraphQL execution context (request headers, cookies, and any values you put on the context object). Prefer `{$request.headers.<name>->first}` when you need a single incoming request header value (`$request.headers` resolves as a value list; use `->first` for one entry):

```text
# Before (still supported via context.headers)
token: '{context.headers.authorization}'
sessionId: '{context.headers.test}'

# After (preferred; Fetch request headers first, then plain context.headers)
token: '{$request.headers.authorization->first}'
sessionId: '{$request.headers.test->first}'
```

OpenAPI / Connect header maps that are a single unmodified dotted `{$request.headers.X}` (or legacy `{context.headers.X}`) promote to Connect `from: "X"`; compound templates, brackets, arrows, `:default`, `|modifier`, `??` / `?!`, and JSON Pointer suffixes stay as `value:` templates. `$response`, `$status`, and `$config` are not supported in Mesh string interpolation.
