<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/fusion-composition`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/fusion-composition.svg)](https://www.npmjs.com/package/@graphql-mesh/fusion-composition)
[![license](https://img.shields.io/npm/l/@graphql-mesh/fusion-composition.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Composition utilities that turn Mesh subgraphs into a supergraph schema.

## Installation

```bash
npm i @graphql-mesh/fusion-composition
# or
pnpm add @graphql-mesh/fusion-composition
```

## Usage

```ts
import { composeSubgraphs } from '@graphql-mesh/fusion-composition'

const result = composeSubgraphs([
  { name: 'users', schema: usersSchema },
  { name: 'posts', schema: postsSchema }
])
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/compose)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
