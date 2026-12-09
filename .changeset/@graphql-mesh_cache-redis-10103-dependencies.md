---
"@graphql-mesh/cache-redis": patch
---

dependencies updates:
  - Updated dependency [`ioredis@^6.1.1` ↗︎](https://www.npmjs.com/package/ioredis/v/6.1.1) (from `^6.0.0`, in `dependencies`)

Narrow IAM connector TLS option handling for ioredis 6.1, where `tls` may be a profile name string or a `ConnectionOptions` object, so spreads type-check under the widened union.
