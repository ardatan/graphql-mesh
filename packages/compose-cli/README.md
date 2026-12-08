<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/compose-cli`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/compose-cli.svg)](https://www.npmjs.com/package/@graphql-mesh/compose-cli)
[![license](https://img.shields.io/npm/l/@graphql-mesh/compose-cli.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

CLI and helpers to compose Mesh subgraphs into a supergraph (`mesh-compose`).

## Installation

```bash
npm i @graphql-mesh/compose-cli
# or
pnpm add @graphql-mesh/compose-cli
```

## Usage

```bash
npx mesh-compose --output supergraph.graphql
```

```ts
import { getComposedSchemaFromConfig, loadGraphQLHTTPSubgraph } from '@graphql-mesh/compose-cli'
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/compose)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
