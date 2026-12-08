<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/subgraph`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/subgraph.svg)](https://www.npmjs.com/package/@graphql-mesh/subgraph)
[![license](https://img.shields.io/npm/l/@graphql-mesh/subgraph.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Build an executable Federation subgraph schema from Mesh subgraph SDL (generated or hand-written)

## Installation

```bash
npm i @graphql-mesh/subgraph
# or
pnpm add @graphql-mesh/subgraph
```

## Usage

```ts
import { buildSubgraphSchema } from '@graphql-mesh/subgraph'

const schema = buildSubgraphSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      hello: String
    }
  `,
  resolvers: {
    Query: {
      hello: () => 'world'
    }
  }
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/serve-subgraph)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
