---
'@graphql-tools/executor-http': patch
---

Identical in-flight HTTP queries coalesce again across distinct client AbortSignals, aborting the shared upstream fetch only when every consumer has aborted. Upstream error extensions always include request.body (POST) and request.url (GET), independent of exposeHTTPDetailsInExtensions.
