---
'@graphql-tools/stitch': patch
---

Remaining `@resolveTo` cases that still fell through to Island are planned as first-class `Fetch` / `BatchFetch` hops: nested object and dotted-destination `sourceArgs` / `additionalArgs`, bracket and JSON-pointer `{root…}` paths, bare `{root}`, `{info.*}`, `sourceSelectionSet`, and `resultType`.

**Migration:** none for `@resolveTo` configs. Those shapes now use `resolveToWrite` / `resolveToBatch` with the same interpolator and deeplySetArgs semantics instead of the Island / additionalResolvers bridge.
