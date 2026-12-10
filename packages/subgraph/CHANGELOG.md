# @graphql-mesh/subgraph

## 0.1.3

### Patch Changes

- Updated dependencies
  [[`7ad5f24`](https://github.com/ardatan/graphql-mesh/commit/7ad5f24875f4affde1b8303e39706b53a074feff),
  [`5d1b95f`](https://github.com/ardatan/graphql-mesh/commit/5d1b95f82298e6581eadb063320b31f716a5e3b1)]:
  - @graphql-mesh/utils@0.108.2
  - @graphql-mesh/json-selection@0.1.1
  - @graphql-mesh/transport-common@2.0.3
  - @graphql-tools/delegate@14.0.2
  - @graphql-mesh/string-interpolation@0.6.2
  - @graphql-mesh/transport-connect@0.13.3
  - @graphql-tools/wrap@12.0.3

## 0.1.2

### Patch Changes

- [#10075](https://github.com/ardatan/graphql-mesh/pull/10075)
  [`a5bef5c`](https://github.com/ardatan/graphql-mesh/commit/a5bef5c5660394ad0555169170a9cc843da39288)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix Federation entity lookup and encapsulate
  roots when serving Mesh subgraph SDL.

  OpenAPI status unions that keep `@connect(entity: true)` on a Query field now wire
  `resolveReference` onto `@key` object members of the union, so `_entities` fills fields like
  `User.name` instead of returning a stub.

  `buildSubgraphSchema` installs local `@resolveTo` resolvers for encapsulate namespace fields
  (`sourceFieldName: "__typename"` returns an empty object; same-schema field targets delegate to
  the inaccessible source field) so HTTP transport does not forward client selections such as
  `gql { ... }` upstream.

- Updated dependencies
  [[`a5bef5c`](https://github.com/ardatan/graphql-mesh/commit/a5bef5c5660394ad0555169170a9cc843da39288)]:
  - @graphql-mesh/transport-connect@0.13.2

## 0.1.1

### Patch Changes

- [#10072](https://github.com/ardatan/graphql-mesh/pull/10072)
  [`3bb25bd`](https://github.com/ardatan/graphql-mesh/commit/3bb25bd846dcf08b266e6d700d1a9427bd3c0423)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix npm publish leaking Yarn `workspace:`
  dependency ranges.

  The Mesh v2 stable release published tarballs whose `package.json` still contained `workspace:*`
  for internal packages (for example `@graphql-mesh/fusion-runtime`, `@graphql-tools/federation`,
  `@graphql-tools/stitch`, and `@graphql-tools/delegate`). Consumers outside this monorepo cannot
  resolve those ranges, so installs fail with errors like `Workspace not found`.

  Root cause: bob copies dependency ranges into `dist/package.json` unchanged, and
  `changeset publish` uses `npm publish` rather than `yarn npm publish`, so Yarn never rewrites
  `workspace:` before upload. This patch republishes the affected packages with concrete semver
  ranges and adds a pre-publish rewrite plus pack guard so the next CI release cannot leak
  `workspace:` again.

- Updated dependencies
  [[`3bb25bd`](https://github.com/ardatan/graphql-mesh/commit/3bb25bd846dcf08b266e6d700d1a9427bd3c0423)]:
  - @graphql-mesh/string-interpolation@0.6.1
  - @graphql-mesh/transport-common@2.0.2
  - @graphql-mesh/transport-connect@0.13.1
  - @graphql-mesh/utils@0.108.1
  - @graphql-tools/delegate@14.0.1
  - @graphql-tools/wrap@12.0.2

## 0.1.0

### Minor Changes

- [#9880](https://github.com/ardatan/graphql-mesh/pull/9880)
  [`35bbe79`](https://github.com/ardatan/graphql-mesh/commit/35bbe799444f9a152c00767440109bbe9fb056bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Add @graphql-mesh/subgraph with
  buildSubgraphSchema

  ### Why

  Authors need one entrypoint that turns Mesh subgraph SDL into an executable Federation subgraph
  for Apollo Router / Hive Gateway without hand-wiring transports and entity resolvers.

  ### What changed

  buildSubgraphSchema accepts { typeDefs, resolvers }, an array of modules, or bare Mesh SDL, plus
  Mesh runtime options (fetch, pubsub, transports, ...) in the second argument. Transports wire
  directive execution automatically; Federation Spec draft @lookup / @is / @internal become entity
  resolvers for Query._entities; Query._service { sdl } is installed.

  ### Migration

  ```ts
  import { createYoga } from 'graphql-yoga'
  import { buildSubgraphSchema } from '@graphql-mesh/subgraph'

  const schema = await buildSubgraphSchema(typeDefs, { pubsub, fetch })
  const yoga = createYoga({ schema })
  ```

- [#9989](https://github.com/ardatan/graphql-mesh/pull/9989)
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1)
  Thanks [@ardatan](https://github.com/ardatan)! - Move @pubsubOperation and @pubsubPublish to the
  published pubsub/v0.1 directive family

  ### Why

  PubSub directives lived under core/v0.1, which mixed transport lifecycle concerns with event
  wiring. A dedicated https://specs.graphql-mesh.dev/pubsub/v0.1 family, optional JSONSelection
  payloads, and gateway key injection make event-driven Federated subscriptions consistent with the
  stitch backbone.

  ### What changed
  - @pubsubOperation and @pubsubPublish move from core/v0.1 to pubsub/v0.1 with no backward
    compatibility for core/v0.1 pubsub imports. Mesh utils export MESH_PUBSUB_DIRECTIVES /
    MESH_PUBSUB_SPEC_URL and reject importing those directives from core/v0.1.
  - Both directives take required pubsubTopic: String! and optional selection: String (and optional
    subgraph). Shared applyPubSubSelection / toPubSubTopicKey live in @graphql-mesh/json-selection.
    pubsubTopic on publish is interpolated (subscribe already was).
  - Gateway @pubsubPublish injects discoverable entity key fields into the mutation selection when
    the client omitted them, publishes a key stub (or an explicit selection), then strips injected
    aliases from the client response. Subscribe hydration fills the rest.
  - A synchronous throw from pubsub.publish during @pubsubPublish is ignored the same way a rejected
    promise is: the mutation result is returned as is.
  - withFilter treats a synchronous throw from the filter function as a skipped event (same as a
    rejected promise or non-true result).

  ### Migration

  ```graphql
  # Before
  extend schema
    @link(
      url: "https://specs.graphql-mesh.dev/core/v0.1"
      import: ["@pubsubOperation", "@pubsubPublish"]
    )

  # After
  extend schema
    @link(
      url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
      import: ["@pubsubOperation", "@pubsubPublish"]
    )
  ```

  ```graphql
  type Mutation {
    updatePost(id: ID!, title: String!): Post
      @pubsubPublish(pubsubTopic: "post:{$args.id}", selection: "{ id }")
  }
  ```

  @graphql-mesh/fusion-runtime takes a major bump for this family cutover.

### Patch Changes

- [#10034](https://github.com/ardatan/graphql-mesh/pull/10034)
  [`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362)
  Thanks [@ardatan](https://github.com/ardatan)! - Connect processDirectives no longer installs
  classic subscribers for @pubsubOperation

  ### Why

  @pubsubOperation is planned as a stitch Subscription hop via context.pubsub. Keeping classic
  subscribe/resolve installation inside Connect duplicated that path and forced a
  @graphql-hive/pubsub dependency on the Connect transport.

  ### What changed
  - Connect processDirectives no longer installs classic subscribe / resolve for @pubsubOperation,
    and ProcessDirectiveArgs no longer accepts pubsub.
  - The Connect transport no longer depends on @graphql-hive/pubsub.
  - Mesh v0 subscriptions reach the stitch planner through the stitching merger's schema-bound
    executor. Single-source bare merging switches to stitching when a source or additional type
    definitions declare a pubsub subscription.
  - OpenAPI, JSON Schema, and RAML handlers no longer install classic subscribers. Loaders still
    stamp pubsub directives for composition.

  ### Migration

  ```ts
  // Before: Connect processDirectives({ pubsub, ... }) wired classic subscribers
  // After: provide Mesh PubSub on the request context; stitch plans the hop
  context.pubsub // required for @pubsubOperation / @resolveTo(pubsubTopic:)
  ```

  Query and Mutation execution, custom subscription resolvers, event errors, aliases, and iterator
  cancellation retain their behavior.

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
  [[`c36d9b8`](https://github.com/ardatan/graphql-mesh/commit/c36d9b8930c971558cd7471c67edf0b3783d808c),
  [`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a53fcc3`](https://github.com/ardatan/graphql-mesh/commit/a53fcc3243dcbe9c401a0f529122cf7358f13716),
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
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1)]:
  - @graphql-tools/delegate@14.0.0
  - @graphql-mesh/transport-connect@0.13.0
  - @graphql-mesh/types@0.108.0
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/json-selection@0.1.0
  - @graphql-mesh/string-interpolation@0.6.0
  - @graphql-mesh/transport-common@2.0.1
  - @graphql-tools/wrap@12.0.1
