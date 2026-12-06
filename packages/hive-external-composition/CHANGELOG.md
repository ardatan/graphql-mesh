# @graphql-mesh/hive-external-composition

## 0.1.0

### Minor Changes

- [#9972](https://github.com/ardatan/graphql-mesh/pull/9972)
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc)
  Thanks [@ardatan](https://github.com/ardatan)! - Add `@graphql-mesh/hive-external-composition` and
  a matching multi-arch Docker image (`ghcr.io/ardatan/mesh-hive-external-composition`) for running
  Hive Console external composition through GraphQL Mesh.

  ### Why

  Hive Console's default composition rejects Federation `@link` versions and Connectors directives
  emitted by Mesh (such as `connect/v0.4` and `federation/v2.14`). Running external composition
  through Mesh lets Hive compose Connectors, Mesh transport subgraphs, and standard Federation
  subgraphs with the same output as `mesh compose`.

  ### Usage

  Run the container with a shared secret and register `https://<your-host>/compose` plus the secret
  under Hive Console **Settings -> External Composition**:

  ```sh
  docker run -p 3069:3069 -e SECRET="your-shared-secret" ghcr.io/ardatan/mesh-hive-external-composition:latest
  ```

  Run the npm CLI directly:

  ```sh
  SECRET="your-shared-secret" npx --package=@graphql-mesh/hive-external-composition mesh-hive-external-composition
  ```

  Or use the portable Fetch API handler (`createExternalCompositionHandler`, built on `fets`,
  `@whatwg-node/server`, and WebCrypto) on Cloudflare Workers, Bun, Deno, Azure Functions, Google
  Cloud Functions, or Node.js:

  ```ts
  import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

  const handler = createExternalCompositionHandler({
    secret: process.env.SECRET!
  })
  ```

### Patch Changes

- Updated dependencies
  [[`c472c2f`](https://github.com/ardatan/graphql-mesh/commit/c472c2f0f57655cefcafcd82ec448500895b982c),
  [`eecdd2e`](https://github.com/ardatan/graphql-mesh/commit/eecdd2eae980480f7a49e02de8679eefb337897d),
  [`9833ed1`](https://github.com/ardatan/graphql-mesh/commit/9833ed1059920f73ac76e9d9e28cfbc8b8016911),
  [`ef3897f`](https://github.com/ardatan/graphql-mesh/commit/ef3897fd8ec24a04a5006a637546207f00ca2128),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`105bac3`](https://github.com/ardatan/graphql-mesh/commit/105bac39fb28d52ea98a0f683d47b674149fdf5b),
  [`61da679`](https://github.com/ardatan/graphql-mesh/commit/61da679fc946374cbb6e18c9de1f4b158df9cc88),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`89668a4`](https://github.com/ardatan/graphql-mesh/commit/89668a42097950f88d6e5cc9e4f14d533a0d741b),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`5c9bcea`](https://github.com/ardatan/graphql-mesh/commit/5c9bceafc25f6a039b26323f64934f22a7cb88f4),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`f9e5ab0`](https://github.com/ardatan/graphql-mesh/commit/f9e5ab0ef31d21d8973b61e8f25417e763a1fca7),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`dc79228`](https://github.com/ardatan/graphql-mesh/commit/dc792289aca741ff81449c996ea38d50a5cb22cf),
  [`94be224`](https://github.com/ardatan/graphql-mesh/commit/94be224fac53773992df7984057545f3404979d9),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`d18f4c3`](https://github.com/ardatan/graphql-mesh/commit/d18f4c3a7ecb1c8f588d25919b8ecb4a8ce357f6),
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`5c0e5e3`](https://github.com/ardatan/graphql-mesh/commit/5c0e5e3406618eab41a0515d7f1d12837cca2c45),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`db730d1`](https://github.com/ardatan/graphql-mesh/commit/db730d1c9d3ecef18e47c879501eac242df486c6),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1),
  [`afe07c9`](https://github.com/ardatan/graphql-mesh/commit/afe07c9654cf75470d9acc594ccab28150d71e01)]:
  - @graphql-mesh/fusion-composition@0.12.0
  - @graphql-mesh/utils@0.108.0
