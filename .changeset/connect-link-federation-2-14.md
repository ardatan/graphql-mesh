---
'@graphql-mesh/transport-connect': minor
'@omnigraph/odata': minor
---

Connect v0.4 now targets Federation 2.14: `FEDERATION_LINK_URL` is `https://specs.apollo.dev/federation/v2.14` instead of `v2.6`.

Apollo's Connectors version matrix requires Federation spec 2.14.1 or newer for `connect/v0.4`, so subgraphs emitted by the OData loader now link Federation 2.14 and need Apollo Router 2.15.0 or newer.
