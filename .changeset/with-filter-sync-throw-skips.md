---
'@graphql-mesh/utils': patch
---

`withFilter` now treats a synchronous throw from the filter function as a skipped event, the same as a rejected promise or a non-true result, instead of rejecting the iterator `next()` call and ending the subscription.
