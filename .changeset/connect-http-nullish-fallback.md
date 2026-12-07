---
'@graphql-mesh/transport-connect': patch
---

Support `??` and `?!` fallbacks inside Connect HTTP `{$...}` path templates (same nullish coalescing as JSONSelection `$()`), so fixtures can avoid Mesh-only `:default`. Quoted `$("...")` fallbacks inside `{$...}` stay intact until evaluation; standalone literals outside braces still expand.
