---
'@graphql-tools/stitch': patch
---

Eligible `@resolveTo` fields whose `sourceArgs` use dotted `{root…}`, `{context.*}`, `{env.*}`, literals, or Mesh string-interpolator modifiers are planned as first-class Fetch hops with `resolveToWrite` (same path as flat `{root.id}` / `{args.*}`). Runtime args are evaluated with `@graphql-mesh/string-interpolation`. Bare `{root}`, `{info.*}`, batch joins (`keysArg` / `keyField` / `valueKeyField`), and nested object `sourceArgs` stay on the Island / additionalResolvers bridge for now.

**Migration:** none for `@resolveTo` configs. Plans that previously fell back to Island for these string templates now use Fetch + `resolveToWrite`; results should match the classic interpolator semantics.
