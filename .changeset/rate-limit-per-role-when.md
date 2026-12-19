---
'@graphql-mesh/plugin-rate-limit': minor
---

Support per-role / conditional rate limits on the same field (`when` / `whenFn`, `skipIf` /
`skipIfFn`, `maxFn`, repeatable `@rateLimit`). Prefer unbraced boolean paths (`$context.isAdmin`;
braced still works). First matching rule wins; `skipIf` or `maxFn` returning `null` bypasses limiting.

Interface selections still consume the interface quota, including `... on User` fragments under an
interface field and narrower interface fragments such as `... on Named`. A concrete implementation
rule is an extra ceiling and cannot loosen that cap. Inherited interface rules pool one quota across
implementing types (interface coordinate). Context-only admissions are not reused across different
resolved maxima. Type-conditioned fragments do not charge or coerce arguments until the runtime type
is known.

Fixes #7551.
