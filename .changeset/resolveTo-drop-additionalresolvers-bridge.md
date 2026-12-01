---
'@graphql-mesh/fusion-runtime': patch
'@graphql-tools/stitch': patch
---

Stop synthesizing classic additionalResolvers from `@resolveTo` on Mesh runtime supergraph load (Fetch / BatchFetch / encapsulate `__typename` are first-class). Keep `@resolveTo` typeDefs merge and directive-definition injection. Subscription `@resolveTo(pubsubTopic:)` still gets classic resolvers.

Map encapsulate `_encapsulated_<groupName>_<field>` `@resolveTo` source fields onto the transport field name when planning Fetch (group name may differ from `sourceName`), so nested encapsulate (#4962) keeps working without the bridge.

**Migration:** none for `@resolveTo` configs. Gateway fields with `@resolveTo` no longer receive generated additionalResolvers for delegation or encapsulate `__typename`; the stitch backbone plans them directly. User-supplied additionalResolvers (non-`@resolveTo`) are unchanged.
