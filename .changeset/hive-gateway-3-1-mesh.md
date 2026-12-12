---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
'@graphql-tools/federation': patch
'@graphql-tools/executor-http': patch
'@graphql-mesh/subgraph': patch
---

Hive Gateway 3.1 alignment for Mesh stitching, federation compose, HTTP subgraph execution, and subgraph entity entry points.

`@graphql-tools/stitch`:

- Planning: Pass 3 cross-wave same-subgraph densify for BatchFetch and Fetch, keep Federation `@provides` external leaves on the providing hop, and skip nested entity Fetches when the uniquely owning subgraph already returns those leaves.
- Omit `@requires` edges when the subgraph has no resolvable `@key`.
- Wrap narrowed `@join__field(type:)` `@provides` selections in typed inline fragments.
- Prefetch leaf-only entity HTTP for mixed root and nested flatten paths once root producers complete, seeding entity reuse so nested wiring can avoid a second upstream round-trip without raising hop count. Prefetch waits for hops that supply an entity key the Fetch does not select itself.
- Keep computed and `@requires` leaves out of the producer-served set, and keep `@provides` leaves when the entity-boundary selection is wrapped in an inline fragment.
- Wire projection: skip response-path array allocation on the first pass, project into plain objects, use `Object.hasOwn`, cache merge-key field names, and classify parent merge keys in one pass on the entity-batch path. Function fields and abstract `resolveType` or `isTypeOf` callbacks re-project with response paths before they run.
- Cache each hop subschema's transformed schema and entity field maps so reuse snapshots skip repeated type lookups on the warm execute path.
- Capture hot ESM bindings once on the backbone execute path (fetch, entity reuse, dataflow).
- Capture remaining hot projection and reuse bindings once, and probe annotated objects with own-property checks so warm execute skips repeated prototype walks.

`@graphql-tools/delegate`:

- Capture hot OBJECT_SUBSCHEMA and merge-field bindings once, and use own-property probes on annotated objects, so the warm execute path skips repeated export getters and prototype walks.

`@graphql-tools/federation`:

- Composition and planning support for resolvable-key `@requires` gating and narrowed `@provides` typing used by the stitch planner above.

`@graphql-tools/executor-http`:

- Import `disposeAbortSignal` from `@graphql-hive/signal` directly (no soft optional call) and set Node engines to `>=22.18.0` for `@graphql-hive/signal@3.1.0`.
- Skip allocating a lazy `response.headers` getter on subgraph HTTP responses when `exposeHTTPDetailsInExtensions` is off. Error paths still keep status, statusText, and body.

`@graphql-mesh/subgraph`:

- `@lookup` resolveReference builds a Query-field-shaped ResolveInfo for the lookup field (including every applicable entity fragment) so Gateway 3.1+ `serveSubgraph` / encapsulate + HTTP transport can delegate without emptying the operation.
- Wire singleton Mesh `@merge` entity entry fields into `_entities` `resolveReference`, including multi-key selection from the representation, nested `argsExpr` objects, and preference for an entry whose key is present on the representation.
