---
'@graphql-mesh/json-selection': minor
'@graphql-mesh/transport-connect': patch
---

Add `@graphql-mesh/json-selection` with the shared JSONSelection evaluator (`applySelection`, `$args` / `$this` / `$env` / `$batch` vars, and `->` methods).

`@graphql-mesh/transport-connect` depends on the shared package and re-exports `applySelection` / `ConnectSelectionExtras` (including `@graphql-mesh/transport-connect/selection`) so existing Connect imports keep working.

### Before

```ts
import {
  applySelection,
  type ConnectSelectionExtras,
} from '@graphql-mesh/transport-connect'; // or a deep directives import
```

### After

```ts
import { applySelection, type JSONSelectionExtras } from '@graphql-mesh/json-selection';
```

Connect re-exports remain supported. For string-interpolation `->first` / `->last` / `->size` without the full evaluator:

```ts
import { splitArrowMethods, applyArrowMethods } from '@graphql-mesh/json-selection';
```
