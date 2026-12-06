# @graphql-mesh/json-selection

## 0.0.1

### Patch Changes

- [#10026](https://github.com/ardatan/graphql-mesh/pull/10026)
  [`1d701b7`](https://github.com/ardatan/graphql-mesh/commit/1d701b79644ef535c4443bd4a80470db77c19b26)
  Thanks [@ardatan](https://github.com/ardatan)! - Add `@graphql-mesh/json-selection` with the
  shared JSONSelection evaluator (`applySelection`, `$args` / `$this` / `$env` / `$batch` vars, and
  `->` methods).

  `@graphql-mesh/transport-connect` depends on the shared package and adds
  `@graphql-mesh/transport-connect/selection` re-exporting `applySelection` /
  `ConnectSelectionExtras`. Deep directive imports of those names also keep working. The package
  root does not export `applySelection`.

  ### Before

  Deep / relative import from the Connect directives module (not a package export):

  ```ts
  import { applySelection, type ConnectSelectionExtras } from '../directives/connect.js'
  ```

  ### After

  ```ts
  import { applySelection, type JSONSelectionExtras } from '@graphql-mesh/json-selection'
  ```

  Or via the Connect selection entry:

  ```ts
  import {
    applySelection,
    type ConnectSelectionExtras
  } from '@graphql-mesh/transport-connect/selection'
  ```

  For string-interpolation `->first` / `->last` / `->size` without the full evaluator:

  ```ts
  import { applyArrowMethods, splitArrowMethods } from '@graphql-mesh/json-selection'
  ```
