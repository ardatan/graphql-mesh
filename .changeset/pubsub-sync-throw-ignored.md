---
'@graphql-mesh/fusion-runtime': patch
---

A synchronous throw from `pubsub.publish` during a `@pubsubPublish` mutation is now ignored the same way a rejected promise is: the mutation result is returned as is, the response is not delayed, and the error is not propagated to the client.
