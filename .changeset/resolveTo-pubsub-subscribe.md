---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-runtime': patch
---

Subscription `@resolveTo(pubsubTopic:)` is a first-class stitch backbone hop (`Subscription`): the backbone executor subscribes via Mesh `context.pubsub` (topic transport), and applies optional `filterBy` / `result`. For each event it hydrates only the missing entity fields (nested merged types included) and keeps the event's payload leaves.

**Migration**

- Mesh fusion-runtime no longer synthesizes classic additionalResolvers from `@resolveTo(pubsubTopic:)` (same as other `@resolveTo` shapes). Provide Mesh PubSub on the request context (`context.pubsub`).
- User-supplied `additionalResolvers` and `@pubsubOperation` subscription wiring are unchanged (schema-execute / Island path).
- Config / SDL for `@resolveTo(pubsubTopic: …)` is unchanged; only the runtime path moves from generated resolvers to the planned hop.
- Limitation: a subscription document that contains `@defer` or `@stream` (even with `if: false`) is routed to schema execution instead of the planned hop. No classic subscribe resolver is generated for `@resolveTo(pubsubTopic:)` anymore, so such a document cannot open that subscription. Remove the incremental directives, or keep a user-supplied `additionalResolvers` / `@pubsubOperation` subscription for that field.
