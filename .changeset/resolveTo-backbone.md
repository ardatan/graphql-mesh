---
"@graphql-mesh/compose-cli": minor
"@graphql-mesh/config": patch
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/fusion-runtime": patch
"@graphql-mesh/json-selection": patch
"@graphql-mesh/types": patch
"@graphql-mesh/utils": minor
"@graphql-tools/stitch": minor
---

@resolveTo is planned as first-class stitch backbone hops

### Why
Classic additionalResolvers and Island bridges for @resolveTo could not share the planned executor path, which blocked batch joins, JSONSelection args, and subscription pubsub topics from using the same hop model as Federation entity fetches.

### What changed
- Flat and dotted {root...} / {args.*} / {context.*} / {env.*} / {info.*} templates, literals, nested object sourceArgs / additionalArgs, bracket and JSON-pointer parent paths, sourceSelectionSet, and resultType become Fetch hops with resolveToWrite (or stay on the planned path when already covered).
- Batch joins (keysArg + keyField, optional valueKeyField) become BatchFetch hops with resolveToBatch.
- sourceArgs / args and additionalArgs accept JSONSelection strings evaluated with applySelection ($this, $batch, and related roots). Classic object maps of pure placeholders compile to the same path at plan time. resultSelection maps remote payload fields onto the gateway selection. Classic keyField, keysArg, result, and filterBy remain.
- Multi-field $batch sourceArgs keep parents distinct when they share a join key but differ in another mapped field. Unique join keys match by valueKeyField; duplicate join keys consume successive same-key rows in response order.
- Previously unsupported shapes (bracketed destination argument paths, quoted-bracket args interpolation keys, number/boolean/null/array leaves) are planned as Fetch / BatchFetch hops, or rejected at compose time with clear diagnostics instead of INCOMPLETE_STITCH_PLAN.
- Subscription @resolveTo(pubsubTopic:) and @pubsubOperation(pubsubTopic:) are a Subscription hop: the backbone subscribes via context.pubsub and applies optional filterBy / result, then hydrates missing entity fields per event.

### Migration
```graphql
# Before: classic object-map sourceArgs
@resolveTo(
  sourceName: "Users"
  sourceTypeName: "Query"
  sourceFieldName: "user"
  sourceArgs: { id: "{root.userId}" }
)

# After: JSONSelection sourceArgs (classic maps still work when every leaf is a pure placeholder)
@resolveTo(
  sourceName: "Users"
  sourceTypeName: "Query"
  sourceFieldName: "user"
  sourceArgs: "{ id: $this.userId }"
)
```

Provide Mesh PubSub on the request context (context.pubsub) for pubsubTopic subscriptions. @graphql-mesh/fusion-runtime no longer synthesizes classic additionalResolvers for these shapes.
