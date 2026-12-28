---
'@graphql-tools/stitch': patch
---

Load objects when a query selects only gateway fields on them

```graphql
{
  part {
    bare
  }
}
```

When `bare` is defined on the gateway and has no `selectionSet`, this query failed with
`INCOMPLETE_STITCH_PLAN`, because no subschema was asked for `part`. The gateway now asks one
subschema for `part { __typename }`, so the resolver of `bare` runs, and a missing part is returned
as `null`.

The same selection on a nested object from another subschema returned `null` for that object without
an error. That object is now loaded too.

A gateway field that `@skip` or `@include` removes is no longer sent to the subschema.
