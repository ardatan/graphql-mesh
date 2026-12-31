---
'@graphql-tools/stitch': patch
---

Fix merge keys that are selected under an alias

Stitching reads merge keys by their response name, the alias when there is one and the field name
otherwise. With `selectionSet: '{ id mergeKey: id }'` and `key: ({ mergeKey }) => mergeKey`, a field
of a nested object was `null`, and with `selectionSet: '{ mergeKey: id }'` the query failed with a
satisfiability error. Both now return the value.

The same applies to aliased inputs of computed fields, aliased composite keys such as
`{ store: depot { ref: code } }`, and interfaces. When the client selects another field under the
response name of a key, as in `{ order { customer { id: referrerId balance } } }`, Stitching keeps
the client's value and still loads the object with the right key.
