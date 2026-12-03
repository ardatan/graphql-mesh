---
'@graphql-mesh/compose-cli': minor
---

New `--subgraph-all` flag for `mesh-compose` writes every subgraph in one run.

### Why

Publishing to a schema registry needs one SDL per subgraph. `--subgraph <name>` only emits a single subgraph, so a project with several subgraphs had to run Mesh Compose once per subgraph, loading and introspecting every source again each time.

### What changed

- **`--subgraph-all`** loads the config once and writes one `<subgraph name>.graphql` file per subgraph into the directory given by `--output` (`-o`). The directory is created when it does not exist. Each file is identical to what `--subgraph <name>` emits, including the `@transport` annotations.
- `--subgraph-all` requires `--output` and cannot be combined with `--subgraph`.
- **`getSubgraphSdlsFromConfig`** is exported from `@graphql-mesh/compose-cli` for programmatic use.

### Migration

Optional. Existing `--subgraph <name>` usage is unchanged.

```sh
# Before: one run per subgraph
npx mesh-compose --subgraph users -o subgraphs/users.graphql
npx mesh-compose --subgraph posts -o subgraphs/posts.graphql

# After: one run for all subgraphs, -o is a directory
npx mesh-compose --subgraph-all -o subgraphs
```
