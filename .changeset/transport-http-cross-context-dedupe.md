---
'@graphql-mesh/transport-http': patch
---

HTTP transport defaults to cross-context in-flight request deduplication so identical concurrent client operations share one upstream fetch, including MeshFetch-style fetch functions. Set `deduplicateInflightRequestsPerContext: true` in transport options to opt back into per-context dedupe.
