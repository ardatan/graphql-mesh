---
'@graphql-tools/executor-common': minor
'@graphql-tools/executor-http': minor
---

Use `requestRawResponse` to opt in to raw bytes for successful JSON responses from the HTTP executor. Read them with `getRawResponseBytes`, or access the execution result fields to parse the response on demand. Deduplicated requests share the bytes and parse independent results when needed.
