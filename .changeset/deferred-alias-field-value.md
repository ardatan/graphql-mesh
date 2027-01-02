---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Return a deferred field's own value when another field uses that name as an alias

`{ book { title: kind ... @defer { x: title } } }` used to return `kind` as `x`. The first payload stored `kind` under the client key `title`, and the deferred resolver read that key because it matched the field name. Likewise, `{ part { label(n: 1) ... @defer { other: label(n: 2) } } }` used to return the value of `label(n: 1)` as `other`. Stitching now reads that key only when it belongs to the same field with the same arguments. The deferred field returns its own value, with or without aliases. The same check now follows a list of an interface or union, and an abstract field above the parent, so `{ nodes { ... on Book { title: kind ... @defer { x: title } } } }` returns the title as `x`.
