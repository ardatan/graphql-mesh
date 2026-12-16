---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
'@graphql-mesh/fusion-composition': patch
---

Break direct Connect self-refs (`User.friends: [User]`) into scalar-leaf wrapper types when the selection cycle/`visited` limit would omit the nest. Schema filters that mark source fields `@inaccessible` also apply to generated wrapper copies and nested `@connect(selection:)` maps. Wrapper provenance stays in-memory only (`meshConnectCycleOf` / related extensions); type renames remap that metadata. No public GraphQL directive is emitted for wrappers. After SDL print/reload (extensions lost), filters still recognize wrappers by `Owner_field` naming plus a unique leaf-owner check.
