---
"@graphql-tools/delegate": major
---

Remove the public isPrototypePollutingKey export from @graphql-tools/delegate

### Why
Prototype-pollution key checks belong in @graphql-tools/utils next to the other object-key helpers, not as a one-off export from delegate.

### What changed
isPrototypePollutingKey is no longer exported from @graphql-tools/delegate. Import isDangerousObjectKey (or isSafeObjectKey) from @graphql-tools/utils instead. setOwnProp remains exported from @graphql-tools/delegate.

### Migration
```ts
// Before
import { isPrototypePollutingKey } from '@graphql-tools/delegate'

// After
import { isDangerousObjectKey } from '@graphql-tools/utils'
```
