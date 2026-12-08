---
'@graphql-tools/stitch': patch
---

Keep interface fields that exist only on one concrete type in the subschema query, and do not repeat the same inline fragment when a field selection is merged with itself.

A stitched interface can select `name` on every member while one subschema defines that field only on a concrete type such as `ProductDeal`. The nested selection planner dropped that field, so a non-null resolver returned null. The same planner also appended an identical `... on ProductDeal` fragment twice when merging a field with its own dependency selection. Both selections are now merged once, and the concrete field stays on the subschema query. The expansion path runs only when the field is absent from the abstract type, and interface key dependencies are still injected so other concrete arms can hop.
