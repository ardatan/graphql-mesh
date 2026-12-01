---
'@graphql-tools/stitch': patch
---

`@resolveTo(requiredSelectionSet:)` is honored on first-class Fetch / BatchFetch hops: the selection is merged into parent Fetch enrichment deps (aliases and field arguments preserved) and unioned with `keyField` / `{root.*}` path injects.

**Migration:** none for `@resolveTo` configs. Required parent leaves that previously relied on the classic additionalResolvers `selectionSet` now appear on planned parent Fetches when the client omits them.
