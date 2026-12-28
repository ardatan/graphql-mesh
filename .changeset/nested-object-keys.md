---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
'@graphql-tools/federation': patch
---

Load nested fields of an entity whose key contains an object

For example, `{ reviews { part { depot { zone } } } }` returned `null` for `zone` without an error when the key of `Part` is `num depot { code }` and another subgraph has `zone`. Stitching did not ask the first subgraph for the key of `Part` because it already had `depot`, or it sent the key without `depot { code }`. Now it asks for the whole key and loads `zone` with it.

This also works when the key has several objects or an object inside an object, when the type has several keys, in lists, for interfaces and unions, in fragments, and with `@skip` and `@include`.

Three related cases are fixed too:

- A field with `@requires` on a field of the key object, for example `tax: String @requires(fields: "site { floor }")` on a type with the key `site { code }`, now gets the required field.
- `{ part { x: qty } topPart { twin { qty x: cost } } }` returned `null` for the second `x`, because both parts were loaded in one request. Now it returns `cost`.
- Stitching could send an object without any selection, such as `lot { site }`. Subgraphs reject such a request, and other fields in it, such as `brand` in `{ users { hits { ... on Tool { brand } } fav { lot { site { floor } } } } }`, came back as `null`.
