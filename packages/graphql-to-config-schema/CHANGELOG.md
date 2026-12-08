# @graphql-mesh/config-schema

## 0.2.1

### Patch Changes

- [#9862](https://github.com/ardatan/graphql-mesh/pull/9862)
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca)
  Thanks [@ardatan](https://github.com/ardatan)! - Add in-repo @graphql-mesh/config-schema for
  generate-config-schema

  ### Why

  Config schema generation needed a workspace-private package on modern @graphql-tools/* with
  GraphQL 16/17 support, succeeding the previous external graphql-to-config-schema package used for
  the same job.

  ### What changed

  Adds @graphql-mesh/config-schema (workspace-private) used by yarn generate-config-schema. It is
  not published until the npm package name is created under @graphql-mesh.

  ### Migration

  No consumer migration. Contributors use the workspace package via yarn generate-config-schema.
