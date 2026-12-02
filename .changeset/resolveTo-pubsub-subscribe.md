---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-runtime': patch
---

Subscription `@resolveTo(pubsubTopic:)` and `@pubsubOperation(pubsubTopic:)` are a first-class stitch backbone hop (`Subscription`): the backbone executor subscribes via Mesh `context.pubsub` (topic transport), and applies optional `filterBy` / `result`. For each event it hydrates only the missing entity fields (nested merged types included) and keeps the event's payload leaves.

**Migration**

- Mesh fusion-runtime no longer synthesizes classic additionalResolvers from `@resolveTo(pubsubTopic:)` (same as other `@resolveTo` shapes). Provide Mesh PubSub on the request context (`context.pubsub`).
- Mesh fusion-runtime no longer synthesizes a classic subscribe/resolve pair for `@pubsubOperation` subscription fields either; they run through the same planned hop (`context.pubsub` was already required). User-supplied `additionalResolvers` subscriptions are unchanged (schema-execute / Island path).
- Config / SDL for `@resolveTo(pubsubTopic: …)` and `@pubsubOperation` is unchanged; only the runtime path moves from generated resolvers to the planned hop.
- Limitation: when the selected subscription operation (or a fragment reachable from it) contains `@defer` or `@stream` (even with `if: false`), the request is routed to schema execution instead of the planned hop. Directives in other operations of the same document do not trigger this. No classic subscribe resolver is generated for `@resolveTo(pubsubTopic:)` / `@pubsubOperation` anymore, so such an operation cannot open that subscription. Remove the incremental directives, or keep a user-supplied `additionalResolvers` subscription for that field.
- A hydration failure on an event (for example a rejecting merge lookup) ends the stream: the source is closed and the original error is propagated to the consumer, who resubscribes to continue.
