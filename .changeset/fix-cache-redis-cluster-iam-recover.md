---
'@graphql-mesh/cache-redis': patch
---

Recover Redis Cluster IAM caches from a failed first connection attempt or a failed first IAM token

Previously a failed first `connect()` or a failed first token was kept around and returned by every later cache call until the process restarted. Now the failure is logged, cache calls go to the client that ioredis keeps reconnecting, and the token refresh timer starts even if the first token fails.
