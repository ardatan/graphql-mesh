---
"@graphql-mesh/transport-ws": patch
"@graphql-tools/executor-graphql-ws": patch
---

Use the global WebSocket API in client-side WebSocket packages

### Why
Node 22+, browsers, Deno, Bun, and Cloudflare Workers provide global WebSocket. Shipping isows / ws added weight and Node-specific types to packages that no longer need them.

### What changed
@graphql-tools/executor-graphql-ws and @graphql-mesh/transport-ws use global WebSocket and drop isows, ws, and @types/ws.

### Migration
Ensure the runtime provides global WebSocket (Node >= 22.18.0 for Mesh's engine range, or a platform global). Remove manual ws polyfills that existed only for these packages.
