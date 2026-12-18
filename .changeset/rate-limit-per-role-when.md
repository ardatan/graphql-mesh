---
'@graphql-mesh/plugin-rate-limit': minor
---

Support per-role / conditional rate limits on the same field (`when` / `whenFn`, `skipIf` /
`skipIfFn`, `maxFn`, repeatable `@rateLimit`). First matching rule wins; `skipIf` or `maxFn → null`
bypasses limiting (e.g. admin unlimited). Fixes #7551.
