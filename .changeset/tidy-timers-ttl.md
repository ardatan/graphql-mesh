---
'@graphql-mesh/cache-inmemory-lru': patch
---

Long TTLs (beyond Node's ~24.8-day `setTimeout` maximum) are chained so entries such as a 30-day rate-limit window stay live instead of expiring almost immediately.
