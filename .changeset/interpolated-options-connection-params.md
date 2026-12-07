---
'@graphql-mesh/string-interpolation': minor
'@graphql-mesh/transport-ws': patch
'@graphql-mesh/graphql': patch
'@graphql-mesh/supergraph': patch
---

Add `getInterpolatedOptionsFactory` for maps that must keep typed placeholder results (objects, arrays, numbers, booleans). WebSocket `connectionParams` in `@graphql-mesh/transport-ws` and the legacy GraphQL / Supergraph handlers use it so `{context.auth}` stays an object. HTTP header maps still go through `getInterpolatedHeadersFactory`, which joins `$request.headers` lists and stringifies values.
