---
'@graphql-tools/delegate': major
---

Remove the public `isPrototypePollutingKey` export from `@graphql-tools/delegate`.

Import `isDangerousObjectKey` (or `isSafeObjectKey`) from `@graphql-tools/utils` instead. `setOwnProp` remains exported from `@graphql-tools/delegate`.

### Migration

```ts
// Before
import { isPrototypePollutingKey } from '@graphql-tools/delegate';

if (isPrototypePollutingKey(key)) {
  // ...
}

// After
import { isDangerousObjectKey } from '@graphql-tools/utils';

if (isDangerousObjectKey(key)) {
  // ...
}
```

`isDangerousObjectKey` is true for `__proto__`, `constructor`, and `prototype` (same keys as the removed helper). Use `isSafeObjectKey` when you also need to reject non-string/non-number keys.
