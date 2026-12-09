# Schema Stitching examples

Working examples from the
[GraphQL Stitching handbook](https://the-guild.dev/graphql/stitching/handbook).

Each folder is a self-contained example (services, gateway, scripts, and tests). Handbook pages link
here for the source.

## Foundation

- [Combining local and remote schemas](./combining-local-and-remote-schemas) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/combining-local-and-remote-schemas)
- [Mutations & subscriptions](./mutations-and-subscriptions) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/mutations-and-subscriptions)
- [Single-record type merging](./type-merging-single-records) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/type-merging-single-records)
- [Array-batched type merging](./type-merging-arrays) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/type-merging-arrays)
- [Type merging with multiple keys](./type-merging-multiple-keys) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/type-merging-multiple-keys)
- [Nullable merges](./type-merging-nullables) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/type-merging-nullables)
- [Custom merge resolvers](./custom-merge-resolvers) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/custom-merge-resolvers)
- [Cross-service interfaces](./type-merging-interfaces) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/type-merging-interfaces)
- [Computed fields](./computed-fields) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/computed-fields)
- [Stitching directives SDL](./stitching-directives-sdl) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/foundation/stitching-directives-sdl)

## Architecture

- [Hot schema reloading](./hot-schema-reloading) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/architecture/hot-schema-reloading)
- [Versioning schema releases](./versioning-schema-releases) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/architecture/versioning-schema-releases)
- [Continuous Integration testing](./continuous-integration-testing) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/architecture/continuous-integration-testing)
- [Public & private APIs](./public-and-private-apis) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/architecture/public-and-private-apis)
- [Persistent connection](./persistent-connection) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/architecture/persistent-connection)

## Other integrations

- [Subservice languages (JavaScript)](./subservice-languages/javascript) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/other-integrations/subservice-languages/javascript)
- [Subservice languages (Ruby)](./subservice-languages/ruby) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/other-integrations/subservice-languages/ruby)
- [GraphQL Upload](./graphql-upload) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/other-integrations/graphql-upload)
- [Federation Supergraph](./federation-supergraph) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/other-integrations/federation-supergraph)
- [Federation to Stitching SDL](./federation-to-stitching-sdl) —
  [handbook](https://the-guild.dev/graphql/stitching/handbook/other-integrations/federation-to-stitching-sdl)

## Run an example

From the monorepo root (after `yarn`):

```bash
yarn workspace @examples/stitching-type-merging-single-records start
```

The Ruby subservice example needs Ruby 3.2+ and Bundler (`bundle install` in
`subservice-languages/ruby`).

## Tests

Example tests use the same fixed localhost ports as the demos (4001+). Run them alone and in-band so
they do not collide with each other or with other Mesh integration suites:

```bash
yarn test:integration-stitching
```
