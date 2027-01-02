---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Fix wrong values when two fields with one response name are selected on the same entity in different
places

For `{ me { nick: bio } users { nick } }`, where `me` is also in `users`, `me.nick` returned the
value of `User.nick` instead of `bio`, without an error. Stitching shares the values of an entity between
its places by response name, so it did not send the request for `bio`. The same happened with two
aliases, such as `x: title` and `x: isbn`, and with fields inside an object of the entity.

Each of these fields now keeps its own value. Some of these queries send a request that was skipped
by mistake before. Introspection fields keep the names the client used.
