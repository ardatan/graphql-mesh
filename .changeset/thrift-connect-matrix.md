---
"@graphql-mesh/fusion-composition": patch
"@graphql-mesh/transport-connect": patch
"@graphql-mesh/transport-thrift": minor
"@omnigraph/thrift": minor
---

Thrift IDL loaders emit @thrift__rpc by default, with optional Connect JSON and ignoreErrorResponses

### Why
Thrift used older annotation names (@fieldTypeMap / @thrift__method / topTypeMap / clientAnnotations) and ignoreExceptions, which did not match other Mesh protocol loaders.

### What changed
- Breaking: @fieldTypeMap / @thrift__method / topTypeMap / clientAnnotations are removed (no dual-read). Regenerate composed SDL.
- Default: binary HTTP Thrift via slim @transport plus per-field @thrift__rpc (compact args / selection).
- Opt-in protocol: 'json' emits Federation @source / @connect (TJSON) for Hive and Apollo Router.
- Loader option ignoreExceptions is renamed to ignoreErrorResponses (same polarity, default true, no alias).

### Migration
```ts
// Before
{ ignoreExceptions: false }

// After
{ ignoreErrorResponses: false }
```

Recompose after upgrade. Use protocol: 'json' only when Connectors/TJSON is required.
