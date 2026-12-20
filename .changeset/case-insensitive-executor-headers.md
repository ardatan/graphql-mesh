---
'@graphql-tools/executor-http': patch
---

Merge custom `Accept`, `Content-Type` and extension headers case-insensitively so they replace the executor defaults instead of producing duplicate headers, keep header names that normalize to `__proto__`, and ignore nullish headers returned by a headers factory.
