---
"@graphql-tools/stitch": patch
---

Harden subscription event hydration and nested gateway-local hops

### Why
Typeless abstract subscription events and nested gateway-local @resolveTo fields on event payloads could null selections, close the stream on type-resolution failures, or skip extend-type / merged payload fields after entity hydration.

### What changed
- Resolve concrete types for typeless abstract subscription events using schema resolveType and possible-type isTypeOf across event stamping, nested hydration, and result projection. Prefer synchronous matches; observe discarded async predicates so rejections cannot crash Node. Type-resolution failures become path-located event results instead of closing the subscription stream.
- Non-null abstract event fields without a concrete runtime type become execution errors. Gateway-local abstract values that still lack a concrete type after sync resolution project interface fields instead of nulling the whole selection.
- Nested gateway-local @resolveTo and Island hops run on subscription event payloads after missing-field entity hydration, including fields added via extend type, merged payload types, batched joins, lists, aliases, and abstract selections.

### Migration
No config change. Re-test subscription payloads that return abstract types or nest gateway-local @resolveTo fields after upgrading.
