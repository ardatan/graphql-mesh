---
'@graphql-tools/stitch': patch
'@graphql-mesh/fusion-runtime': patch
---

`@resolveTo` is planned as first-class stitch backbone hops instead of Island + generated additionalResolvers.

**Fetch / BatchFetch**

- Flat and dotted `{root…}` / `{args.*}` / `{context.*}` / `{env.*}` / `{info.*}` templates (including Mesh string-interpolator modifiers), literals, nested object `sourceArgs` / `additionalArgs`, bracket and JSON-pointer parent paths, bare `{root}`, `sourceSelectionSet`, and `resultType` become `Fetch` hops with `resolveToWrite` (or stay on the planned path when already covered).
- Batch joins (`keysArg` + `keyField`, optional `valueKeyField`) become `BatchFetch` hops with `resolveToBatch`: one subgraph root-field call packs parent keys and writes results back (index-aligned or by `valueKeyField`). Nested `sourceArgs` / `additionalArgs` are flattened to leaf paths before merge so leaves under the same top-level key compose; exact leaf collisions prefer `additionalArgs`.
- `@resolveTo(requiredSelectionSet:)` merges into parent Fetch enrichment deps (aliases and field arguments preserved) and unions with `keyField` / `{root.*}` path injects. Conflicting client fields under the same response key are isolated under `__mesh_rss_*` aliases so join inputs keep the required args.

**Runtime / Mesh**

- Mesh fusion-runtime no longer synthesizes classic additionalResolvers from `@resolveTo` on supergraph load for these hops (Fetch / BatchFetch / encapsulate `__typename` are first-class). `@resolveTo` typeDefs merge and directive-definition injection remain. Subscription `@resolveTo(pubsubTopic:)` still gets classic resolvers.
- Encapsulate `_encapsulated_<groupName>_<field>` source names map onto the transport field when planning Fetch (group name may differ from `sourceName`).

**Migration:** none for `@resolveTo` configs. Plans that previously used the Island / additionalResolvers bridge for the shapes above now use `resolveToWrite` / `resolveToBatch` with the same interpolator and deeplySetArgs semantics. User-supplied additionalResolvers that are not derived from `@resolveTo` are unchanged. Gateway fields with `@resolveTo` no longer receive generated additionalResolvers for delegation or encapsulate `__typename`.
