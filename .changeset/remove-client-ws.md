---
'@graphql-tools/executor-graphql-ws': patch
'@graphql-mesh/transport-ws': patch
---

Use the global `WebSocket` API (available natively in Node 22+, browsers, Deno, Bun, and Cloudflare Workers) in client-side WebSocket packages instead of `isows` and `ws`, and drop `isows`, `ws`, and `@types/ws` from `@graphql-tools/executor-graphql-ws` and `@graphql-mesh/transport-ws`.
