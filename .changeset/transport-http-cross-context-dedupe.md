---
'@graphql-mesh/transport-http': patch
---

Restores Gateway-era HTTP transport default of cross-context in-flight request deduplication (deduplicateInflightRequestsPerContext: false), including for MeshFetch-style fetch functions. Set deduplicateInflightRequestsPerContext: true in transport options to opt into per-context dedupe.
