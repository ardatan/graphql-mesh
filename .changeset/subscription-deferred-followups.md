---
'@graphql-tools/stitch': patch
---

Harden subscription event hydration and nested gateway-local hop guards:

- Resolve concrete types for typeless abstract subscription events using schema `resolveType` and possible-type `isTypeOf` across event stamping, nested hydration, and result projection.
- Canonicalize object-valued field arguments in `resolveLocalFieldResult` so reordered object keys avoid redundant hydration lookups while preserving list item order.
- Preserve ancestor fragment type conditions across nested field descents on `Fetch`, `BatchFetch`, and `Island` hops so non-matching event subtypes skip nested local hops.
- Preserve selection-specific hydrated slots and original sibling values when aliased event selections shadow schema fields.
