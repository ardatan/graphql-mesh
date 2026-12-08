---
'@graphql-tools/executor-http': patch
---

Restores Gateway-era inflight dedupe and upstream error extensions: identical in-flight queries coalesce without partitioning by client AbortSignal, and error extensions always include request.body (POST) and request.url (GET) independent of exposeHTTPDetailsInExtensions.
