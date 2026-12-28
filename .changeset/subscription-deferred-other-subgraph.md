---
'@graphql-tools/delegate': patch
---

Keep the error when a subscription defers a field of another subgraph

A subscription cannot load fields of another subgraph later. When the subscription only deferred those fields, Stitching still changed the request, and the event came back with `null` and no error. The request now stays as the client wrote it, so the missing data is still an error. Subscriptions that defer fields of the subgraph that serves them are unchanged.
