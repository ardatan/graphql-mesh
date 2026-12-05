---
'@graphql-tools/federation': minor
'@graphql-tools/stitch': minor
'@graphql-tools/delegate': patch
---

Support Federation `@context` / `@fromContext` (join v0.5 `contextArguments`) on the stitch backbone path.

When a supergraph field carries `@join__field(contextArguments: ...)`, Mesh reconstructs the hidden subgraph argument, plans a separate entity hop after the nearest `@context` ancestor is fetched, and injects the context value as a variable (grouping entities by distinct context tuples). Nullable multi-group hops alias `_entities_N` into one subgraph request; non-null contextual args keep one request per group. Contextual arguments stay off the public API schema. Bridge fields, response aliases, and interface ancestors are supported. `@context` providers are passed as a `stitchSchemas` option onto `stitchingInfo.contextProviders`. Progressive-override labels/handler live on `stitchingInfo` from `stitchSchemas` options (gateway OVERRIDE_LABELS bag / standalone labels). Public `@fromContext` args are stripped in `onStitchedSchema` before backbone root proxies attach. Backbone executor / `info.schema` wiring is #9896.

**Migration:**
- `@context` / `@fromContext`: no action for schemas without those directives. Supergraphs composed with Federation join v0.5 `contextArguments` now resolve those fields on the Mesh stitch backbone. Clients must not pass contextual arguments (they are not part of the public schema).
- Progressive-override labels: callers that relied on `schema.extensions.overrideLabels` (or read `stitchingInfo.overrideLabels` / `stitchingInfo.handleProgressiveOverride`) must pass `overrideLabels` / `handleProgressiveOverride` to `stitchSchemas` or `attachBackboneExecutor`, even when the schema has no contextual directives. Otherwise the executor no longer keys plans by the enabled labels.
- Backbone executor accessors: callers that read `schema.extensions.backboneExecutor`, `stitchingInfo.backboneExecutor`, or `stitchingInfo.backboneExecutorOptions`, or that imported `BackboneExecutorOptions`, should use root proxies / `getBackboneExecutorBySchema(schema)`.

Also includes correctness follow-ups on the same path:

- Pathless contextual error expansion filters typed-fragment leaves by each parent's runtime type (mixed covering Book/Movie Fetches).
- Bridge injection is scoped to the provider occurrence that needs it (for example `buyer` vs sibling `reviewer` of the same `User` type).
- Context path walks combine repeated same-response-key selections (`wrapper { id }` + `wrapper { transactions }`).
- Late fold gives ordinary `BatchFetch` only its own completion IDs when Parallel with contextual hops.
