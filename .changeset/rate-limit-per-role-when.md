---
'@graphql-mesh/plugin-rate-limit': minor
---

Support per-role / conditional rate limits on the same field (`when` / `whenFn`, `skipIf` /
`skipIfFn`, `maxFn`, repeatable `@rateLimit`). Predicates read the Generic Auth user that
`@requiresScopes` reads (`context.currentUser`, default scopes at `currentUser.scope`).
`when` and `skipIf` match only boolean `true`, so map that scope to a boolean such as
`$context.currentUser.admin`, or read the scope in `whenFn` / `skipIfFn`. Prefer unbraced boolean
paths (braced still works). An identifier uses `currentUser` only when the template names it.
Without `identifier` or `identifyFn`, the bucket uses the authorization header or network metadata,
so operators must set an identifier to bucket by the Generic Auth user. `@requiresScopes` still
decides access. Rate-limit only chooses the budget. First matching rule wins. Limiting is bypassed
only when `skipIf` is exactly `true`. `maxFn` returning `null` also bypasses limiting.

Interface selections still consume the interface quota, including `... on User` fragments under an
interface field and narrower interface fragments such as `... on Named`. A concrete implementation
rule is an extra ceiling and cannot loosen that cap. Inherited interface rules pool one quota across
implementing types (interface coordinate). Context-only admissions are not reused across different
resolved maxima. Type-conditioned fragments do not charge or coerce arguments until the runtime type
is known. Interface conditions apply only to the active field selection, including
composite fields and separate occurrences of one named fragment. Each list item,
including elements of an interface list, keeps the interface quota of the branch
that produced it. Unbraced `$args` predicates defer abstract preflight the same
way braced predicates do. Overlapping executes keep separate admissions even when
they reuse one arguments object. Nested list elements keep their own runtime
types, merged field selections keep every active interface ceiling, and a
concrete refusal does not debit an interface ceiling that was only previewed.
Unconfigured composite fields keep the execution `fieldResolver`. Abstract type
resolution is shared with the executor. Runtime fragment walks reuse spreads and
stay within the preflight selection bound. Per-request rate-limit state lives on
the GraphQL execution context, so overlapping executes stay isolated without
`node:async_hooks`.

Fixes #7551.
