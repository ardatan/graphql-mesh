---
'@graphql-mesh/transport-connect': minor
'@omnigraph/odata': minor
'@graphql-mesh/fusion-composition': minor
---

Connect v0.4 now targets Federation 2.14: `FEDERATION_LINK_URL` is `https://specs.apollo.dev/federation/v2.14` instead of `v2.6`.

Apollo's Connectors version matrix requires Federation spec 2.14.1 or newer for `connect/v0.4`, so subgraphs emitted by the OData loader now link Federation 2.14 and need Apollo Router 2.15.0 or newer.

Mesh Compose accepts Federation `@link` versions up to v2.14. Guild composition only knows older spec versions, so before composing, Mesh Compose rewrites a Federation `@link` above Guild's highest supported version (up to v2.14) to that version, keeping the `import` list. Lower versions are left alone, and versions above v2.14 are not rewritten and fail composition with the usual "Invalid version" error. The final supergraph is not changed by this.
