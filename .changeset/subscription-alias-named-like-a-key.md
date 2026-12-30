---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
'@graphql-tools/wrap': patch
---

Fix subscriptions, `@defer` and `@stream` when a client alias has the name of a field Stitching needs

For `subscription { partTouched { num: label name } }`, where `num` is the key of `Part` and another
subgraph has `name`, Stitching asked for `label` and the key under the same name. A subgraph that
validates requests rejected the subscription. With other subgraphs the label was sent as the key, so
`name` was wrong or missing. The same happened with an alias named like a `@requires` input, a part
of a composite or nested key, or `__typename`, and in operations with `@defer` or `@stream`.

Stitching now requests such a client field under an internal alias that starts with `__stitch_alias_`. The
response and its error paths keep the name the client used. Other operations send the same subgraph
requests as before.

The same alias still returns the client field when the whole selection under the field is deferred, as in
`{ part { ... @defer { num: name cost } } }`.
