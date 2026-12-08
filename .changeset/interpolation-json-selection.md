---
"@graphql-mesh/compose-cli": minor
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/graphql": patch
"@graphql-mesh/json-selection": patch
"@graphql-mesh/string-interpolation": minor
"@graphql-mesh/supergraph": patch
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/transport-mongo": minor
"@graphql-mesh/transport-neo4j": minor
"@graphql-mesh/transport-sql": minor
"@graphql-mesh/transport-thrift": minor
"@graphql-mesh/transport-ws": patch
"@graphql-tools/stitch": minor
"@omnigraph/json-schema": minor
"@omnigraph/odata": minor
"@omnigraph/raml": minor
"@omnigraph/soap": minor
"@omnigraph/sql": minor
"@omnigraph/thrift": minor
---

Consistent $-prefixed interpolation, fallback operators, and shared JSONSelection

### Why
Mesh templates, binder DSLs, Connect selections, and WebSocket connectionParams used overlapping but inconsistent placeholder syntax. A shared evaluator and $-prefixed aliases keep authors on one mental model without breaking legacy {env.*} forms.

### What changed
- stringInterpolator resolves {$env.*}, {$args.*}, {$context.*}, {$this.*} (alias of {root.*}), and {$request.headers.*}, plus $env.* / $args.* in binder DSLs, alongside legacy {env.*} / {args.*} / {context.*} / {root.*}.
- Braced templates support ?? and ?! fallbacks ({$env.API_HOST ?? "localhost"}), including after ->first / ->last / ->size. Shared helpers live in @graphql-mesh/json-selection.
- getInterpolatedOptionsFactory keeps typed placeholder results (objects, arrays, numbers, booleans) for maps such as WebSocket connectionParams. HTTP header maps still use getInterpolatedHeadersFactory.
- New @graphql-mesh/json-selection package hosts applySelection and related helpers. transport-connect depends on it and re-exports applySelection from @graphql-mesh/transport-connect/selection.

### Migration
```ts
// Before
"{env.API_HOST}"
"{context.auth}"

// After (legacy forms still work)
"{$env.API_HOST ?? "localhost"}"
// connectionParams object placeholders keep object shape via getInterpolatedOptionsFactory
```

```ts
import { applySelection } from '@graphql-mesh/json-selection'
// or
import { applySelection } from '@graphql-mesh/transport-connect/selection'
```
