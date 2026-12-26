# @graphql-mesh/transport-mongo

## 0.2.4

### Patch Changes

#### Republish under the `latest` npm tag

[#10328](https://github.com/ardatan/graphql-mesh/pull/10328) · [`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2) · Thanks [@ardatan](https://github.com/ardatan)

The previous version was published under the `alpha` tag only, so `latest` still pointed to the
version before it. Its contents were correct. This release makes the same code available under
`latest`.

#### Updated dependencies

[`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2)

- `@graphql-mesh/transport-common@2.0.9`

## 0.2.3

### Patch Changes

#### dependencies updates:

[#10319](https://github.com/ardatan/graphql-mesh/pull/10319) · [`d227d14`](https://github.com/ardatan/graphql-mesh/commit/d227d143c9f529306db9599f562e7cec0f5a47d1) · Thanks [@ardatan](https://github.com/ardatan)

- Updated dependency [`mongodb@^8.0.0` ↗︎](https://www.npmjs.com/package/mongodb/v/8.0.0) (from `^7.10.1`, in `dependencies`)

#### dependencies updates:

[#10321](https://github.com/ardatan/graphql-mesh/pull/10321) · [`748e41b`](https://github.com/ardatan/graphql-mesh/commit/748e41bb9ea7b8b4a84b5b7322d2fbd16a0a1a9a) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`mongodb@^8.0.0` ↗︎](https://www.npmjs.com/package/mongodb/v/8.0.0) (from `^7.10.1`, in `dependencies`)

#### Updated dependencies

[`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d)

- `@graphql-mesh/transport-common@2.0.8`

## 0.2.2

### Patch Changes

#### dependencies updates:

[#10281](https://github.com/ardatan/graphql-mesh/pull/10281) ·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
· Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency
  [`@graphql-tools/utils@^13.2.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/13.2.4)
  (from `^13.2.3`, in `dependencies`)

#### dependencies updates:

[#10294](https://github.com/ardatan/graphql-mesh/pull/10294) ·
[`97ba822`](https://github.com/ardatan/graphql-mesh/commit/97ba822b5f5c70317445b45d2420d5b74c95246e)
· Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`mongodb@^7.10.1` ↗︎](https://www.npmjs.com/package/mongodb/v/7.10.1) (from
  `^7.10.0`, in `dependencies`)

#### Remove unused loader pubsub options and deprecated helper exports.

[#10291](https://github.com/ardatan/graphql-mesh/pull/10291) ·
[`5855ae7`](https://github.com/ardatan/graphql-mesh/commit/5855ae7c961d9ffbf672cabf43fa1fcbc06012ff)
· Thanks [@dependabot](https://github.com/apps/dependabot)

Migration:

- JSON Schema, OpenAPI, and RAML loaders no longer accept `pubsub`. Pass PubSub to the Mesh or
  Gateway runtime. Loaders still keep pubsub directives and do not install subscription resolvers.
- Import `applySelection` from `@graphql-mesh/json-selection`.
  `@graphql-mesh/transport-connect/selection` is removed.
- Use `JSONSelectionExtras` instead of `ConnectSelectionExtras`.
- Use `BuildSubgraphTypeDefs` instead of `BuildSubgraphSchemaTypeDefs`.
- Use `buildDiscriminatorAbstractSpread` instead of `buildDiscriminatorTypenameSelection`.
- Use `withRenamedEnumDefaults` instead of `withRenamedEnumDefault`.
- Stop calling `collapseSingletonXmlArrays`. Connect XML results are normalized internally.
- Mongo `@mongo` directives should use `query` and `sort`. The deprecated `filter`, `where`, and
  `orderBy` arguments are removed.
- Use `planSelection` instead of `collectBelongsToJoins`, and `parseSqlDirectiveMappings` instead of
  `parseArgsAndSelection`. The deprecated SQL `encodeCursor` and `decodeCursor` helpers are removed.
- SOAP still re-exports `CONNECT_LINK_URL`, `ConnectDirective`, `LinkDirective`, and
  `SourceDirective`. Those definitions now come from `@graphql-mesh/transport-connect`.
- Mesh JSON Schema, OpenAPI, and RAML handlers still accept `pubsub` from Mesh handler options. They
  no longer forward it to the loaders.
- `restoreExtraDirectives` stays exported from `@graphql-mesh/fusion-runtime` and remains a no-op.

#### Updated dependencies

[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`4eb1af6`](https://github.com/ardatan/graphql-mesh/commit/4eb1af64512dcdb8cd52376d73a9809ea4c1a20d)

- `@graphql-mesh/transport-common@2.0.7`
- `@graphql-mesh/utils@0.108.7`
- `@graphql-mesh/string-interpolation@0.6.5`

## 0.2.1

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)
- Updated dependencies
  [[`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)]:
  - @graphql-mesh/string-interpolation@0.6.3
  - @graphql-mesh/transport-common@2.0.4
  - @graphql-mesh/utils@0.108.3

## 0.2.0

### Minor Changes

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - Consistent $-prefixed interpolation, fallback
  operators, and shared JSONSelection

  ### Why

  Mesh templates, binder DSLs, Connect selections, and WebSocket connectionParams used overlapping
  but inconsistent placeholder syntax. A shared evaluator and $-prefixed aliases keep authors on one
  mental model without breaking legacy {env.*} forms.

  ### What changed
  - stringInterpolator resolves {$env._}, {$args._}, {$context._}, {$this._} (alias of {root._}),
    and {$request.headers._}, plus $env.* / $args.* in binder DSLs, alongside legacy {env._} /
    {args._} / {context._} / {root._}.
  - Braced templates support ?? and ?! fallbacks ({$env.API_HOST ?? "localhost"}), including after
    ->first / ->last / ->size. Shared helpers live in @graphql-mesh/json-selection.
  - getInterpolatedOptionsFactory keeps typed placeholder results (objects, arrays, numbers,
    booleans) for maps such as WebSocket connectionParams. HTTP header maps still use
    getInterpolatedHeadersFactory.
  - New @graphql-mesh/json-selection package hosts applySelection and related helpers.
    transport-connect depends on it and re-exports applySelection from
    @graphql-mesh/transport-connect/selection.

  ### Migration

  ```ts
  // Before
  "{env.API_HOST}"
  "{context.auth}"

  // After (legacy forms still work)
  "{$env.API_HOST ?? "localhost"}"
  // connectionParams object placeholders keep object shape via getInterpolatedOptionsFactory
  ```

  ```ts
  import { applySelection } from '@graphql-mesh/json-selection'
  // or
  import { applySelection } from '@graphql-mesh/transport-connect/selection'
  ```

- [#9841](https://github.com/ardatan/graphql-mesh/pull/9841)
  [`5c9bcea`](https://github.com/ardatan/graphql-mesh/commit/5c9bceafc25f6a039b26323f64934f22a7cb88f4)
  Thanks [@ardatan](https://github.com/ardatan)! - Mongo subgraph stack with @mongo__* directives
  and transport kind mongo

  ### Why

  Mongoose was used for both compose/bootstrap and runtime. Native MongoDB driver execution with
  hand-writable op-specific directives matches other Mesh protocol stacks.

  ### What changed

  Adds @omnigraph/mongo and @graphql-mesh/transport-mongo with hand-writable @mongo__* directives
  and transport kind: "mongo". Mongoose remains compose/bootstrap only; runtime uses the native
  MongoDB driver. GraphQL roots mirror MongoDB collection methods (findOneUser / findUsers / ...).

  ### Migration

  Point Compose at the Mongo loader and serve with transport kind mongo. Regenerate composed SDL.
  Prefer @mongo__* field directives for hand-written subgraphs as documented in the Mongo protocol
  pages.

### Patch Changes

- [#10017](https://github.com/ardatan/graphql-mesh/pull/10017)
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Dependency updates consolidated for release

  ### Why

  Many packages had pending dependency bumps (tools utils, drivers, and related peers).
  Consolidating them into one changeset keeps the release notes readable.

  ### What changed

  Patch-level dependency updates across Mesh packages, GraphQL Tools packages used by Mesh,
  Omnigraph loaders, and json-machete. Notable entries include:
  - Broader @graphql-tools/utils / related bumps already listed in the prior consolidated dependency
    changeset
  - @graphql-mesh/cli: rimraf ^6.1.4, get-tsconfig ^4.14.6
  - @graphql-mesh/json-selection: add @graphql-tools/utils and graphql ^16 || ^17 peer
  - @graphql-mesh/migrate-config-cli: prettier ^3.10.2
  - @graphql-mesh/plugin-rate-limit: add picomatch ^4.0.7
  - @graphql-mesh/transport-connect: remove unused @graphql-hive/pubsub; add @graphql-hive/signal
    ^3.0.0
  - Mongo packages: mongodb ^7.10.0
  - Neo4j packages: neo4j-driver ^6.3.2
  - @graphql-mesh/transport-sql: @dataplan/pg ^1.2.2

  ### Migration

  No consumer API migration. Install updated packages with the usual workspace upgrade.

- Updated dependencies
  [[`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1)]:
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/string-interpolation@0.6.0
  - @graphql-mesh/transport-common@2.0.1

## 0.1.0

### Major Changes

- Initial draft: execute `@mongo` FIND_ONE / FIND_MANY / COUNT from `query` / `selection` mappings
  via the native MongoDB driver (no Mongoose at runtime).
