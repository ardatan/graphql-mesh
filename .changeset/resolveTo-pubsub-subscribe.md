---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-runtime': patch
---

Subscription `@resolveTo(pubsubTopic:)` is a first-class stitch backbone hop (`Subscription`): the backbone executor subscribes via Mesh `context.pubsub` (topic transport), and applies optional `filterBy` / `result`. For each event on a stitched gateway schema it hydrates only the missing entity fields (nested merged types included) and keeps the event's payload leaves; schemas without stitching info run the planned `continue` Fetch/BatchFetch tree instead.

**Migration**

- Mesh fusion-runtime no longer synthesizes classic additionalResolvers from `@resolveTo(pubsubTopic:)` (same as other `@resolveTo` shapes). Provide Mesh PubSub on the request context (`context.pubsub`).
- User-supplied `additionalResolvers` and `@pubsubOperation` subscription wiring are unchanged (schema-execute / Island path).
- Config / SDL for `@resolveTo(pubsubTopic: …)` is unchanged; only the runtime path moves from generated resolvers to the planned hop.
