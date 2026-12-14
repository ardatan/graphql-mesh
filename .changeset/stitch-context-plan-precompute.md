---
'@graphql-tools/stitch': patch
---

Move stitch plan AST walks out of execute and projection. Execute reads plan stamps for context documents, alias templates, leaf keys, reuse, merge keys, hydrate programs, delegated documents, and root field lists. Runtime decisions stay limited to request values, skip and include results, concrete types, parent data, and context group count.
