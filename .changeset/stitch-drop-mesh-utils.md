---
"@graphql-tools/stitch": patch
"@graphql-mesh/json-selection": patch
---

`@graphql-tools/stitch` no longer depends on `@graphql-mesh/utils`. Shared `@resolveTo` helpers (`normalizeResolveToArgs`, `parseResolveToCoordinate`, `RESOLVE_TO_DIRECTIVE_SDL`) now live in `@graphql-mesh/json-selection`. `@graphql-mesh/utils` still re-exports them, so existing imports keep working.
