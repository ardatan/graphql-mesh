---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
---

Break direct Connect self-refs (`User.friends: [User]`) into scalar-leaf wrapper types when the selection cycle/`visited` limit would omit the nest.
