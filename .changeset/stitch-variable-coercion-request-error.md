---
'@graphql-tools/stitch': patch
---

Variable coercion failures from the Mesh stitch executor now return a request error: `{ errors }` with no `data` key, and each error carries `extensions.http.status = 400`. Gateways that use `application/graphql-response+json` can answer HTTP 400 instead of HTTP 200 with `"data": null`.
