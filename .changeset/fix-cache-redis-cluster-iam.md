---
'@graphql-mesh/cache-redis': patch
---

Fix Redis Cluster IAM authentication with ioredis 6

Since ioredis 6 the cluster's connection pool creates node connections from its own copy of `redisOptions`, so the IAM token password getter was never seen and every node got `AUTH` with an empty password. The getter is now installed on the pool's copy too.
