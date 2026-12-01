---
'@graphql-mesh/fusion-runtime': patch
'@graphql-tools/stitch': patch
---

Stop synthesizing classic additionalResolvers from `@resolveTo` on Mesh runtime supergraph load (Fetch / BatchFetch / encapsulate `__typename` are first-class). Keep `@resolveTo` typeDefs merge and directive-definition injection. Subscription `@resolveTo(pubsubTopic:)` still gets classic resolvers.

**Migration:** none for `@resolveTo` configs. Gateway fields with `@resolveTo` no longer receive generated additionalResolvers for delegation or encapsulate `__typename`; the stitch backbone plans them directly. User-supplied additionalResolvers (non-`@resolveTo`) are unchanged.
