---
'@graphql-mesh/transport-connect': patch
---

Support `??` and `?!` fallbacks inside Connect HTTP `{$...}` path templates (same nullish coalescing as JSONSelection `$()`), so fixtures can avoid Mesh-only `:default`.

Quoted `$("...")` fallbacks inside `{$...}` stay intact until evaluation (including braces inside the quoted literal, which stay one expression and are path-encoded). Standalone literals outside braces still expand. Mesh `:default` values such as `$(4001)` still expand to `4001`. Evaluated `??` / method-chain inserts are not re-parsed as template syntax, so a client value like `{env.SECRET}` is sent literally and does not read env.
