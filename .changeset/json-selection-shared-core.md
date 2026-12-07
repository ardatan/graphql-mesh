---
'@graphql-mesh/json-selection': patch
'@graphql-mesh/transport-connect': patch
'@graphql-mesh/string-interpolation': patch
---

Add `@graphql-mesh/json-selection` with the shared JSONSelection evaluator (`applySelection`, `$args` / `$this` / `$env` / `$batch` vars, and `->` methods).

`@graphql-mesh/transport-connect` depends on the shared package and adds `@graphql-mesh/transport-connect/selection` re-exporting `applySelection` / `ConnectSelectionExtras`. Deep directive imports of those names also keep working. The package root does not export `applySelection`.

`@graphql-mesh/string-interpolation` depends on the shared package for `splitArrowMethods` / `applyArrowMethods` (`{$request.headers.x->first}` and friends).

### Before

Deep / relative import from the Connect directives module (not a package export):

```ts
import {
  applySelection,
  type ConnectSelectionExtras,
} from '../directives/connect.js';
```

### After

```ts
import { applySelection, type JSONSelectionExtras } from '@graphql-mesh/json-selection';
```

Or via the Connect selection entry:

```ts
import {
  applySelection,
  type ConnectSelectionExtras,
} from '@graphql-mesh/transport-connect/selection';
```

For string-interpolation `->first` / `->last` / `->size` without the full evaluator:

```ts
import { splitArrowMethods, applyArrowMethods } from '@graphql-mesh/json-selection';
```
