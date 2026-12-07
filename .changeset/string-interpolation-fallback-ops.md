---
'@graphql-mesh/string-interpolation': minor
'@graphql-mesh/json-selection': patch
---

Support `??` and `?!` fallbacks in Mesh braced string templates (`{$env.API_HOST ?? "localhost"}`, `{$request.headers.x-tenant->first ?? "default"}`), reusing the shared helpers from `@graphql-mesh/json-selection`.

### What changed

- **`@graphql-mesh/json-selection`**: exports `splitFallbackOperator`, `needsFallback`, `applyFallbackOperator`, and `parseConnectorsLiteralArg`. JSONSelection `$()` bodies use the same helpers for `??` / `?!` (`??` replaces `null`/`undefined`; `?!` replaces only `undefined`).
- **`@graphql-mesh/string-interpolation`**: every braced template site (operationHeaders, pubsubTopic, object-form sourceArgs values, Connect HTTP templates, and other interpolator consumers) understands `??` / `?!`, including after `->first` / `->last` / `->size`, nested fallbacks, and path or literal RHS values (quoted strings, Connectors `$("…")` / `$(n)` literals, JSON numbers with exponents, and JSON objects/arrays). Quoted `$("…")` / `$('…')` fallback RHS values are scanned brace-aware so braces inside the quoted literal stay one expression until evaluation (and are then path-encoded when used in Connect HTTP paths). Evaluated `??` / method-chain inserts are not re-parsed as template syntax, so a client value like `{env.SECRET}` is sent literally and does not read env. Full method chains such as `->split` / `->get` / `->match` evaluate through shared JSONSelection `evalPath`. Mesh-only `:default` and `|` modifiers keep working for backward compatibility; a top-level `:default` colon before `??` / `?!` stays the legacy default text; `:default` values such as `$(4001)` expand to `4001`. `parseInterpolationStrings` / `getInterpolationKeys` also collect selection keys from fallback RHS paths. Embedded header-list formatting follows the selected fallback branch (`list={$args.x ?? $request.headers.y}` joins as `a, b`).

### Migration

No breaking changes. Existing `{path:default}` and `{path|modifier}` templates continue to work. Prefer `??` / `?!` for new templates (including Connect / OpenAPI endpoints that used Mesh `:default`):

```text
# Before (still supported)
http://{$env.API_HOST:localhost}
http://localhost:{context.headers['x-upstream-port']:4001}
http://localhost:{$context.headers['x-upstream-port']:$(4001)}
X-Tenant: {$request.headers.x-tenant->first:default}

# After (preferred)
http://{$env.API_HOST ?? "localhost"}
http://localhost:{$request.headers['x-upstream-port']->first ?? 4001}
X-Tenant: {$request.headers.x-tenant->first ?? "default"}
```

`??` keeps empty strings, `0`, and `false`; it only falls back for `null` / `undefined`. `?!` keeps an explicit `null` and only falls back when the left side is missing (`undefined`).
