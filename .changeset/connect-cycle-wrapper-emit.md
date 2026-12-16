---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
---

Break direct Connect self-refs (`User.friends: [User]`) into scalar-leaf wrapper types when the selection cycle/`visited` limit would omit the nest — so Apollo Router dual-run no longer hits `CIRCULAR_REFERENCE` / `CONNECTORS_UNRESOLVED_FIELD`. Opt out with `connectSelection: { breakCycles: false }`.
