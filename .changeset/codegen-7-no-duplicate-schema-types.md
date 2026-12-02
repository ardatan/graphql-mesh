---
'@graphql-mesh/cli': patch
---

Do not emit the schema enums and input types twice in the generated artifacts. `@graphql-codegen/typescript-operations` v7 re-emits the schema types used by the operations, which caused `Identifier has already been declared` errors when an operation referenced an enum.
