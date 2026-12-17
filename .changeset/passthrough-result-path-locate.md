---
'@graphql-tools/stitch': patch
---

Locate pathless hop **result** errors on single-subschema passthrough onto active root field paths (and null those fields), matching classic lean `pushResultErrors` and the existing passthrough throw locate. Fixes gateway upstream-retry / empty-body validation responses that return `{ errors }` without `path` instead of throwing.
