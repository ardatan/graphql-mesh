---
'@graphql-tools/stitch': minor
'@graphql-tools/federation': minor
'@graphql-tools/executor-http': minor
'@graphql-mesh/subgraph': minor
---

Hive Gateway 3.1 alignment for Mesh stitching, federation compose, HTTP subgraph execution, and subgraph entity entry points.

`@graphql-tools/stitch`:

- Planning hop quality: Pass 3 cross-wave same-subgraph densify for BatchFetch and Fetch, keep Federation `@provides` external leaves on the providing hop, and skip nested entity Fetches when the uniquely owning subgraph already returns those leaves.
- Omit `@requires` edges when the subgraph has no resolvable `@key` (Hive Router #2019).
- Wrap narrowed `@join__field(type:)` `@provides` selections in typed inline fragments (Hive Router #2017).
- Prefetch leaf-only entity HTTP for mixed root and nested flatten paths once root producers complete, seeding entity reuse so nested wiring can avoid a second upstream round-trip without raising hop count.
- Wire projection: skip response-path array allocation on the first pass, project into plain objects, use `Object.hasOwn`, cache merge-key field names, and classify parent merge keys in one pass on the entity-batch path.

`@graphql-tools/federation`:

- Composition and planning support for resolvable-key `@requires` gating and narrowed `@provides` typing used by the stitch planner above.

`@graphql-tools/executor-http`:

- Import `disposeAbortSignal` from `@graphql-hive/signal` directly (no soft optional call) and set Node engines to `>=22.18.0` for `@graphql-hive/signal@3.1.0`.
- Skip allocating a lazy `response.headers` getter on subgraph HTTP responses when `exposeHTTPDetailsInExtensions` is off. Error paths still keep status, statusText, and body.

`@graphql-mesh/subgraph`:

- `@lookup` resolveReference builds a Query-field-shaped ResolveInfo for the lookup field (including the entity fragment) so Gateway 3.1+ `serveSubgraph` / encapsulate + HTTP transport can delegate without emptying the operation.
- Wire singleton Mesh `@merge` entity entry fields into `_entities` `resolveReference`, including multi-key selection from the representation.
