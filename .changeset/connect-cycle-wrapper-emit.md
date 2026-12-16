---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
'@graphql-mesh/fusion-composition': patch
---

Break direct Connect self-refs (`User.friends: [User]`) into scalar-leaf wrapper types when the selection cycle/`visited` limit would omit the nest. Schema filters that mark source fields `@inaccessible` also apply to generated wrapper copies and nested `@connect(selection:)` maps. Wrappers carry printable `@meshConnectCycleWrapper(of:)` provenance so SDL reload and type renames keep that mirroring.
