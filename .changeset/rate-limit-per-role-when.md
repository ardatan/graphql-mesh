---
'@graphql-mesh/plugin-rate-limit': minor
---

Support per-role / conditional rate limits on the same field (`when` / `whenFn`, `skipIf` /
`skipIfFn`, `maxFn`, repeatable `@rateLimit`). Prefer unbraced boolean paths (`$context.isAdmin`;
braced still works). First matching rule wins; `skipIf` or `maxFn → null` bypasses limiting.
Fixes #7551.
