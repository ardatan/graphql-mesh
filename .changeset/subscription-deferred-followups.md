---
'@graphql-tools/stitch': patch
---

Harden subscription event hydration and nested gateway-local hop guards:

- Resolve concrete types for typeless abstract subscription events using schema `resolveType` and possible-type `isTypeOf` across event stamping, nested hydration, and result projection. Prefer synchronous `isTypeOf` matches without waiting on earlier pending predicates, and observe discarded async predicates so their rejections cannot crash Node. Treat type-resolution failures as path-located event results instead of closing the subscription stream. Non-null abstract event fields without a concrete runtime type become execution errors.
- Pass the published event as `info.rootValue` during stamping and hydration, and skip hydration or continuation work after the consumer cancels.
- Canonicalize object-valued field arguments in `resolveLocalFieldResult` so reordered object keys avoid redundant hydration lookups while preserving list item order. Nested argued fields with matching response keys still hydrate when their arguments differ from the client selection, including when the client repeats the same response key across multiple field selections.
- Preserve ancestor fragment type conditions across nested field descents on `Fetch`, `BatchFetch`, and `Island` hops so non-matching event subtypes skip nested local hops. Merged continuations plan nested locals from original selections so inline fragment guards are not dropped by flattening, including through nested merged descents when `omitLocalFields` is set. Narrower concrete ancestor guards can absorb wider abstract selections they imply, and partially overlapping guards still copy abstract selections onto the concrete hop while runtime suppression requires selection coverage.
- Preserve selection-specific hydrated slots and original sibling values when aliased event selections shadow schema fields, including when a sole schema-field write would overwrite another selection's response key.
