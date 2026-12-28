---
'@graphql-tools/stitch': patch
---

Keep the fields of a list when the list also has `null` items and two subgraph requests return parts of
it. If one request returned `text` and a later one returned `item` for the same `reviews` list, a `null`
review in that list made `text` `null` for all the other reviews too. This happened only with
`getBackboneExecutorBySchema`, not with `execute`.
