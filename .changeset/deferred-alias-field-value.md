---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Return a deferred field's own value when another field uses that name as an alias

`{ book { title: kind ... @defer { x: title } } }` used to return `kind` as `x`. The first payload stored `kind` under the client key `title`, and the deferred resolver read that key because it matched the field name. Stitching now reads `title` only when that key belongs to `Book.title`. The deferred field returns its own value, with or without aliases.
